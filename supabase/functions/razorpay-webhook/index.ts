// @ts-nocheck
import { createClient } from 'npm:@supabase/supabase-js@2';
/* Razorpay tells this function when a payment link is paid. It checks the signature and the amount, then marks the order Paid. */
const sb = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'), {auth:{persistSession:false}});
const enc = new TextEncoder();
async function sign(secret, body){
  const k = await crypto.subtle.importKey('raw', enc.encode(secret), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(body)))].map(b => b.toString(16).padStart(2, '0')).join('');
}
const same = (a, b) => { if(a.length !== b.length) return false; let d = 0; for(let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
async function processEvent(evt){
  if(evt.event !== 'payment_link.paid') return 'ignored';
  const pl = evt.payload && evt.payload.payment_link && evt.payload.payment_link.entity;
  if(!pl || !pl.reference_id) return 'ignored';
  const r = await sb.from('orders').select('id,total,paid').eq('id', pl.reference_id).maybeSingle();
  if(r.error) throw new Error(r.error.message);
  const o = r.data;
  if(!o) return 'unknown order';
  if(o.paid === 'Yes') return 'already paid';
  if(Math.round(Number(o.total) * 100) !== Number(pl.amount_paid)){ console.error('Amount mismatch for', o.id, o.total, pl.amount_paid); return 'amount mismatch'; }
  const u = await sb.from('orders').update({paid:'Yes'}).eq('id', o.id);
  if(u.error) throw new Error(u.error.message);
  await sb.from('pings').update({at: new Date().toISOString()}).eq('id', 1);
  return 'paid';
}
Deno.serve(async req => {
  const secret = Deno.env.get('RAZORPAY_WEBHOOK_SECRET');
  if(!secret) return new Response('not configured', {status:503});
  const body = await req.text();
  if(!same(await sign(secret, body), req.headers.get('x-razorpay-signature') || '')) return new Response('bad signature', {status:400});
  let evt; try{ evt = JSON.parse(body); }catch(e){ return new Response('bad json', {status:400}); }
  try{ console.log(await processEvent(evt)); }catch(e){ console.error(e); return new Response('error', {status:500}); }
  return new Response('ok');
});
