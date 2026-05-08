# Supabase Setup (one-time, ~10 min)

The app uses Supabase for accounts, shared inventory, and shared brand settings. Anyone signed in to the same Supabase project sees the same data in real time.

## 1. Create a project

1. Go to <https://supabase.com> → **Start your project** → sign in with GitHub or email.
2. **New project** → name it (e.g., `van-rein-labels`), set a strong DB password, pick a region close to you.
3. Wait ~2 min for provisioning.

## 2. Get your keys

In the Supabase dashboard for your new project:

1. Left sidebar → **Project Settings** (gear) → **API**.
2. Copy the **Project URL** and the **anon public** key.

## 3. Add the keys to the app

Create a file named `.env.local` in the project root (next to `package.json`) with:

```
VITE_SUPABASE_URL=https://YOUR-PROJECT.supabase.co
VITE_SUPABASE_ANON_KEY=eyJhbGciOi...your-anon-key...
```

Restart the dev server (`npm run dev`) after creating it.

## 4. Create the tables

In Supabase: **SQL Editor** → **New query** → paste the SQL below → **Run**.

```sql
-- Shared brand profile (single row, anyone signed in can update)
create table if not exists brand_profile (
  id int primary key default 1,
  business_name text not null default 'VAN REIN FARMS',
  tagline text not null default 'KEEP FROZEN',
  est_year text not null default '2017',
  logo text,
  custom_cuts jsonb not null default '{}'::jsonb,
  custom_proteins jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id),
  constraint brand_profile_singleton check (id = 1)
);

insert into brand_profile (id) values (1) on conflict do nothing;

-- Shared inventory
create table if not exists inventory (
  id uuid primary key default gen_random_uuid(),
  meat text not null,
  meat_key text not null,
  cut text not null,
  packed date not null,
  use_by date not null,
  weight text default '',
  units text default '',
  lot text not null,
  checked boolean not null default false,
  added_at timestamptz not null default now(),
  added_by uuid references auth.users(id)
);

create index if not exists inventory_added_at_idx on inventory(added_at desc);

-- Row-level security: any signed-in user can read & write
alter table brand_profile enable row level security;
alter table inventory enable row level security;

create policy "auth read brand" on brand_profile for select to authenticated using (true);
create policy "auth update brand" on brand_profile for update to authenticated using (true) with check (true);
create policy "auth insert brand" on brand_profile for insert to authenticated with check (true);

create policy "auth read inv" on inventory for select to authenticated using (true);
create policy "auth insert inv" on inventory for insert to authenticated with check (true);
create policy "auth update inv" on inventory for update to authenticated using (true) with check (true);
create policy "auth delete inv" on inventory for delete to authenticated using (true);

-- Enable realtime so other devices update instantly
alter publication supabase_realtime add table inventory;
alter publication supabase_realtime add table brand_profile;
```

### Already ran the SQL before this update?

If you created the tables before recent updates, run this once to add new columns:

```sql
alter table inventory add column if not exists units text default '';
alter table brand_profile add column if not exists custom_cuts jsonb not null default '{}'::jsonb;
alter table brand_profile add column if not exists custom_proteins jsonb not null default '[]'::jsonb;
```

## 5. Create your first user

Sign up in the app — first user gets created via the Sign Up tab on the login screen.

By default, Supabase sends a confirmation email. To skip that for an internal team:
**Authentication** → **Providers** → **Email** → toggle off **Confirm email** → Save.

To stop new signups (so only invited users can join):
**Authentication** → **Providers** → **Email** → toggle off **Enable Sign-Ups**. Then add new users manually via **Authentication** → **Users** → **Invite**.

## Done

Reload the app. You should see the login screen, and after signing in everything syncs through Supabase.
