// @ts-nocheck
import { createClient } from "npm:@supabase/supabase-js@2";
/* Store rules. One copy of this logic runs in the Supabase function and in the demo. */
class UserError extends Error {}
const DEFAULT_UPI = 'paytmqr6ql1ek@ptys';
const STATUSES = ['New','Accepted','Packed','Out for delivery','Completed','Cancelled'];
const SETTING_KEYS = ['upiId','deliveryFee','freeAbove','minOrder','slots','hours','area','fssai'];
const MUTATING = new Set(['login','placeOrder','cancelOrder','sendUtr','updateOrder','saveProducts','deleteProduct','saveSettings']);
async function handle(req, db, env){
  const fail = m => { throw new UserError(m); };
  const str = (v,n) => String(v == null ? '' : v).trim().slice(0, n || 120);
  const num = v => Math.max(0, Math.round((+v || 0) * 100) / 100);
  const phoneOf = v => { const p = str(v,20).replace(/\D/g,'').slice(-10); if(!/^[6-9]\d{9}$/.test(p)) fail('Enter a 10-digit mobile number.'); return p; };
  const settings = async () => { const raw = await db.getSettings(), s = {}; SETTING_KEYS.forEach(k => s[k] = raw[k] == null ? '' : String(raw[k])); s.upiId = s.upiId || DEFAULT_UPI; return s; };
  const me = async () => { const t = str(req.token,80); return (t && await db.customerByToken(t)) || fail('Please log in again.'); };
  const admin = async () => { await db.rateCheck('admin', 10); if(!env.isAdmin(str(req.password,100))){ await db.rateHit('admin', 900); fail('Wrong admin password.'); } };
  const adminData = async () => ({orders: await db.listOrders({limit:300}), products: await db.listProducts(false), settings: await settings(), customers: await db.listCustomers(1000)});
  const cleanProduct = p => ({id: str(p.id,60), cat: str(p.cat,60) || 'Others', en: str(p.en) || fail('Product name is needed.'), ta: str(p.ta), pack: str(p.pack,40),
    mrp: num(p.mrp), price: num(p.price) || fail('Selling price is needed for ' + str(p.en)), avail: !(p.avail === false || p.avail === 'false'), img: /^https:\/\//.test(p.img || '') ? str(p.img,500) : ''});

  const out = await (async () => { switch(req.action){
    case 'catalog': { const s = await settings(); s.online = !!env.online; return {products: await db.listProducts(true), settings: s}; }
    case 'login': {
      const phone = phoneOf(req.phone), name = str(req.name,60);
      let c = await db.customerByPhone(phone);
      if(!c){
        if(!name) fail('First time here? Please enter your name too.');
        await db.rateCheck('newcust', 100); await db.rateHit('newcust', 3600);
        c = {phone, name, address:'', token: env.uuid()}; await db.saveCustomer(c);
      } else if(!c.token){ c.token = env.uuid(); await db.saveCustomer(c); }
      return {phone:c.phone, name:c.name, address:c.address || '', token:c.token};
    }
    case 'placeOrder': {
      const c = await me(), s = await settings();
      if(!Array.isArray(req.items) || !req.items.length || req.items.length > 80) fail('Your cart must have 1 to 80 products.');
      await db.rateCheck('orders', 300);
      if(await db.countOrders(c.phone, 'New') >= 5) fail('You have 5 orders waiting. Please call the shop.');
      const want = new Map();
      for(const i of req.items){ const qty = Math.floor(+i.qty); if(!(qty >= 1 && qty <= 50)) fail('Quantity must be 1 to 50.'); const id = str(i.id,60); want.set(id, Math.min(50, (want.get(id) || 0) + qty)); }
      const found = await db.productsByIds([...want.keys()]);
      const items = [...want].map(([id,qty]) => { const p = found.find(x => x.id === id && x.avail !== false && String(x.avail) !== 'false') || fail('An item in your cart is no longer available. Remove it and try again.');
        return {id:p.id, en:p.en, ta:p.ta, pack:p.pack, price:+p.price, mrp:+p.mrp, qty}; });
      const subtotal = num(items.reduce((t,i) => t + i.price * i.qty, 0));
      const mode = req.mode === 'Delivery' ? 'Delivery' : 'Pickup', address = str(req.address,300);
      if(mode === 'Delivery' && !address) fail('Enter your delivery address.');
      if(mode === 'Delivery' && subtotal < num(s.minOrder)) fail('Minimum order for delivery is ₹' + num(s.minOrder));
      const fee = mode === 'Delivery' && !(num(s.freeAbove) && subtotal >= num(s.freeAbove)) ? num(s.deliveryFee) : 0;
      const pay = req.pay === 'Online' && env.online ? 'Online' : req.pay === 'UPI' && s.upiId ? 'UPI' : 'Cash';
      let order = await db.createOrder({phone:c.phone, name:c.name, mode, address: mode === 'Delivery' ? address : '', slot:str(req.slot,60), note:str(req.note,200), pay, subtotal, fee, total:num(subtotal + fee), items});
      if(pay === 'Online'){
        try{ const link = await env.createPayLink(order); order = await db.updateOrder(order.id, {pay_url: link.url}); }
        catch(e){ console.error('pay link failed', e); order = await db.updateOrder(order.id, {pay: 'Cash'}); order.payNote = 'Online payment is not available right now. Pay cash on delivery, or by UPI from My orders.'; }
      }
      if(mode === 'Delivery') await db.saveCustomer(Object.assign({}, c, {address}));
      return order;
    }
    case 'myOrders': { const c = await me(); return db.listOrders({phone:c.phone, limit:30}); }
    case 'cancelOrder': case 'sendUtr': {
      const c = await me(), o = await db.getOrder(str(req.id,30));
      if(!o || o.phone !== c.phone) fail('Order not found.');
      if(req.action === 'cancelOrder'){ if(o.status !== 'New') fail('The shop has started this order. Please call to cancel.'); return db.updateOrder(o.id, {status:'Cancelled'}); }
      const u = str(req.utr,30); if(!/^\d{12}$/.test(u)) fail('The UPI reference number has 12 digits.');
      return db.updateOrder(o.id, {utr:u});
    }
    case 'adminData': await admin(); return adminData();
    case 'updateOrder': {
      await admin(); const o = await db.getOrder(str(req.id,30)) || fail('Order not found.'), patch = {};
      if(STATUSES.includes(req.status)) patch.status = req.status;
      if(req.paid === 'Yes' || req.paid === 'No') patch.paid = req.paid;
      if(Object.keys(patch).length) await db.updateOrder(o.id, patch);
      return adminData();
    }
    case 'saveProducts': {
      await admin(); if(!Array.isArray(req.products) || !req.products.length || req.products.length > 5000) fail('Send 1 to 5000 products.');
      const clean = req.products.map(cleanProduct), old = await db.listProducts(false);
      const byId = new Map(old.map(p => [p.id, p])), byKey = new Map(old.map(p => [p.en + '|' + p.pack, p])), rows = new Map();
      clean.forEach(p => { const ex = byId.get(p.id) || byKey.get(p.en + '|' + p.pack); if(ex){ p.id = ex.id; p.img = p.img || ex.img || ''; } else if(!p.id) p.id = env.uuid(); rows.set(p.id, p); });
      await db.upsertProducts([...rows.values()]);
      return adminData();
    }
    case 'deleteProduct': await admin(); await db.deleteProduct(str(req.id,60)); return adminData();
    case 'saveSettings': { await admin(); const o = {}; SETTING_KEYS.forEach(k => o[k] = str(req.settings && req.settings[k], 200)); await db.setSettings(o); return adminData(); }
    default: fail('Unknown request.');
  } })();
  if(MUTATING.has(req.action)) await db.touch();
  return out;
}

/* Database adapter: Supabase tables. Every read and write goes through the service key, which only the function holds. */
function supaDb(sb){
  const ok = r => { if(r.error) throw new Error(r.error.message); return r.data; };
  const pages = async make => { const out = []; for(let i = 0;; i += 1000){ const rows = ok(await make().range(i, i + 999)); out.push(...rows); if(rows.length < 1000) break; } return out; };
  const fmt = iso => new Date(iso).toLocaleString('en-IN', {timeZone:'Asia/Kolkata', day:'2-digit', month:'2-digit', year:'numeric', hour:'2-digit', minute:'2-digit', hour12:false});
  const ord = o => o && Object.assign({}, o, {date: fmt(o.created_at), items: o.items || []});
  return {
    async getSettings(){ const s = {}; ok(await sb.from('settings').select('key,value')).forEach(r => s[r.key] = r.value); return s; },
    async setSettings(o){ ok(await sb.from('settings').upsert(Object.entries(o).map(([key,value]) => ({key,value})))); },
    async listProducts(onlyAvail){ return pages(() => { let q = sb.from('products').select('*').order('en').order('pack').order('id'); return onlyAvail ? q.eq('avail', true) : q; }); },
    async productsByIds(ids){ return ok(await sb.from('products').select('*').in('id', ids)); },
    async upsertProducts(rows){ for(let i = 0; i < rows.length; i += 500) ok(await sb.from('products').upsert(rows.slice(i, i + 500))); },
    async deleteProduct(id){ ok(await sb.from('products').delete().eq('id', id)); },
    async customerByPhone(phone){ return ok(await sb.from('customers').select('*').eq('phone', phone).maybeSingle()); },
    async customerByToken(token){ return ok(await sb.from('customers').select('*').eq('token', token).maybeSingle()); },
    async saveCustomer(c){ ok(await sb.from('customers').upsert({phone:c.phone, name:c.name, address:c.address || '', token:c.token})); },
    async listCustomers(n){ return ok(await sb.from('customers').select('phone,name,address').order('created_at', {ascending:false}).limit(n)); },
    async createOrder(o){ return ord(ok(await sb.from('orders').insert(o).select().single())); },
    async getOrder(id){ return ord(ok(await sb.from('orders').select('*').eq('id', id).maybeSingle())); },
    async updateOrder(id, patch){ return ord(ok(await sb.from('orders').update(patch).eq('id', id).select().single())); },
    async listOrders({phone, limit}){ let q = sb.from('orders').select('*').order('created_at', {ascending:false}).limit(limit); if(phone) q = q.eq('phone', phone); return ok(await q).map(ord); },
    async countOrders(phone, status){ const r = await sb.from('orders').select('id', {count:'exact', head:true}).eq('phone', phone).eq('status', status); if(r.error) throw new Error(r.error.message); return r.count || 0; },
    async rateCheck(key, max){ const r = ok(await sb.from('rate').select('*').eq('key', key).maybeSingle()); if(r && new Date(r.reset_at).getTime() > Date.now() && r.n >= max) throw new UserError('Too many tries. Please wait 15 minutes and try again.'); },
    async rateHit(key, secs){ const r = ok(await sb.from('rate').select('*').eq('key', key).maybeSingle()), live = r && new Date(r.reset_at).getTime() > Date.now();
      ok(await sb.from('rate').upsert({key, n: live ? r.n + 1 : 1, reset_at: live ? r.reset_at : new Date(Date.now() + secs * 1000).toISOString()})); },
    async touch(){ try{ await sb.from('pings').update({at: new Date().toISOString()}).eq('id', 1); }catch(e){} }
  };
}

const sb = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'), {auth:{persistSession:false}});
const KEY_ID = Deno.env.get('RAZORPAY_KEY_ID'), KEY_SECRET = Deno.env.get('RAZORPAY_KEY_SECRET'), ADMIN = Deno.env.get('ADMIN_PASSWORD') || '', SITE = Deno.env.get('SITE_URL') || '';
const same = (a, b) => { if(a.length !== b.length) return false; let d = 0; for(let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
const env = {
  uuid: () => crypto.randomUUID(),
  online: !!(KEY_ID && KEY_SECRET),
  isAdmin: p => ADMIN.length >= 8 && same(p, ADMIN),
  createPayLink: async o => {
    const r = await fetch('https://api.razorpay.com/v1/payment_links', {method:'POST', headers:{'Content-Type':'application/json', Authorization:'Basic ' + btoa(KEY_ID + ':' + KEY_SECRET)},
      body: JSON.stringify(Object.assign({amount: Math.round(o.total * 100), currency:'INR', reference_id:o.id, description:'Order ' + o.id + ' - Sri Balamurugan Super Market',
        customer:{name:o.name, contact:'+91' + o.phone}, notify:{sms:false, email:false}, reminder_enable:false}, SITE ? {callback_url: SITE, callback_method:'get'} : {}))});
    const j = await r.json();
    if(!r.ok || !/^https:\/\//.test(j.short_url || '')) throw new Error('Razorpay: ' + JSON.stringify(j).slice(0, 300));
    return {url: j.short_url, id: j.id};
  }
};
Deno.serve(async req => {
  const cors = {'Access-Control-Allow-Origin': Deno.env.get('ALLOWED_ORIGIN') || '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS'};
  const send = (o, status = 200) => new Response(JSON.stringify(o), {status, headers: Object.assign({'Content-Type':'application/json'}, cors)});
  if(req.method === 'OPTIONS') return new Response('ok', {headers: cors});
  if(req.method !== 'POST') return send({ok:false, error:'POST only'}, 405);
  try{
    const text = await req.text(); if(text.length > 2000000) throw new UserError('Request too large.');
    return send({ok:true, data: await handle(JSON.parse(text), supaDb(sb), env)});
  }catch(e){
    if(e instanceof UserError) return send({ok:false, error:e.message});
    console.error(e); return send({ok:false, error:'Something went wrong. Please try again.'});
  }
});
