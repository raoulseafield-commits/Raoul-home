-- Creates the first administrator. Run once with psql variables:
--   psql ... -v username=admin -v password='temporary password' -f bootstrap_admin.sql
-- The admin must replace this password at first sign-in.
with new_user as (
  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, email_change, email_change_token_new, recovery_token)
  values (
    '00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated',
    :'username' || '@jennysplace.app', extensions.crypt(:'password', extensions.gen_salt('bf', 10)), now(),
    '{"provider":"email","providers":["email"],"jp_managed":true}', '{}', now(), now(), '', '', '', '')
  returning id, email
), ident as (
  insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  select gen_random_uuid(), id, id::text,
         jsonb_build_object('sub', id::text, 'email', email, 'email_verified', true),
         'email', now(), now(), now()
  from new_user
)
insert into public.profiles (id, username, full_name, role, must_change_password)
select id, :'username', 'Administrator', 'admin', true from new_user;
