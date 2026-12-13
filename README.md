# Sri Balamurugan Super Market - online store

- `index.html` is the whole website (host it free on Vercel, Cloudflare Pages or Netlify).
- `supabase/schema.sql` creates the database tables (already applied to the shop's Supabase project).
- `supabase/functions/api` is the shop's backend function (deployed, JWT check off because it does its own checks).
- `supabase/functions/razorpay-webhook` is optional, for automatic online payment confirmation.

The owner password lives only in Supabase > Edge Functions > Secrets as `ADMIN_PASSWORD`. Never put passwords or secret keys in this repository.
