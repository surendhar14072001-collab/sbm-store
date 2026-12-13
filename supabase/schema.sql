-- Sri Balamurugan Super Market online store: run once in Supabase > SQL Editor.
create sequence if not exists order_seq start 1001;

create table if not exists products (
  id text primary key default gen_random_uuid()::text,
  cat text not null default 'Others', en text not null, ta text not null default '', pack text not null default '',
  mrp numeric(10,2) not null default 0, price numeric(10,2) not null check (price > 0),
  avail boolean not null default true, img text not null default '', created_at timestamptz not null default now());
create index if not exists products_name on products (en, pack);

create table if not exists customers (
  phone text primary key, name text not null, address text not null default '', token text, created_at timestamptz not null default now());
create unique index if not exists customers_token on customers (token);

create table if not exists orders (
  id text primary key default ('W' || nextval('order_seq')),
  created_at timestamptz not null default now(),
  phone text not null references customers(phone), name text not null,
  mode text not null check (mode in ('Delivery','Pickup')), address text not null default '', slot text not null default '', note text not null default '',
  pay text not null default 'Cash', paid text not null default 'No', utr text not null default '', pay_url text not null default '',
  subtotal numeric(10,2) not null, fee numeric(10,2) not null default 0, total numeric(10,2) not null,
  status text not null default 'New', items jsonb not null);
create index if not exists orders_phone on orders (phone, created_at desc);
create index if not exists orders_created on orders (created_at desc);

create table if not exists settings (key text primary key, value text not null default '');
create table if not exists rate (key text primary key, n int not null default 0, reset_at timestamptz not null);
create table if not exists pings (id int primary key default 1 check (id = 1), at timestamptz not null default now());

insert into pings (id) values (1) on conflict do nothing;
insert into settings (key, value) values ('deliveryFee','20'), ('freeAbove','500'), ('minOrder','200'), ('slots','Today evening, Tomorrow morning')
  on conflict do nothing;

-- Permissions: the api function (service_role) can use everything; the public website key can only see the pings row.
grant usage on schema public to anon, authenticated, service_role;
grant all on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;
grant select on pings to anon, authenticated;

-- Nobody can read or change the tables directly from the website. Only the "api" function can, with its private key.
alter table products enable row level security;
alter table customers enable row level security;
alter table orders enable row level security;
alter table settings enable row level security;
alter table rate enable row level security;
alter table pings enable row level security;

-- The one exception: the website may watch the "pings" row. It holds only a time stamp, no shop or customer data.
drop policy if exists "watch pings" on pings;
create policy "watch pings" on pings for select to anon, authenticated using (true);
do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'pings') then
    alter publication supabase_realtime add table pings;
  end if;
end $$;
