# Super Save Route Builder

Dispatcher web app for building optimized weekly toilet-service routes from trr111 Route Detail Reports.

- Live: https://ssgmickelby.github.io/route-tool/
- Sign-in is invite-only (Supabase Auth). All data access is enforced by row-level security in the database; this repo contains no customer data, passwords or secret keys. The Supabase "publishable" key in `src/cloud.js` is designed to be public.
- Edit files in `src/`, then run `python3 build.py` to regenerate `index.html`.
- Database schema: `db/`.
