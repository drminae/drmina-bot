-- Additive, server-only schema. No campaign, consent, message, or reservation changes.
create table public.pc_contact_profiles (
  phone text primary key check(phone ~ '^[1-9][0-9]{9,14}$'),
  parent_name text not null default '' check(char_length(parent_name)<=100),
  relationship text not null default '' check(relationship in ('','Mother','Father','Guardian','Patient','Other')),
  patients jsonb not null default '[]' check(jsonb_typeof(patients)='array' and jsonb_array_length(patients)<=20),
  about text not null default '' check(char_length(about)<=250),
  notes text not null default '' check(char_length(notes)<=2000),
  tags jsonb not null default '[]' check(jsonb_typeof(tags)='array' and jsonb_array_length(tags)<=20),
  concern text not null default 'none' check(concern in ('none','new','awaiting','contacted','resolved')),
  reminders jsonb not null default '[]' check(jsonb_typeof(reminders)='array' and jsonb_array_length(reminders)<=30),
  stars jsonb not null default '[]' check(jsonb_typeof(stars)='array' and jsonb_array_length(stars)<=250),
  photo text check(photo is null or (char_length(photo)<=180000 and photo like 'data:image/jpeg;base64,%')),
  version uuid not null default gen_random_uuid(),
  updated_at timestamptz not null default now(),
  updated_by text not null
);
create table public.pc_contact_profile_audit (
  id uuid primary key default gen_random_uuid(),
  phone text not null,
  version uuid not null,
  actor text not null,
  event text not null check(event in ('INSERT','UPDATE')),
  occurred_at timestamptz not null default now()
);
alter table public.pc_contact_profiles enable row level security;
alter table public.pc_contact_profile_audit enable row level security;
revoke all on public.pc_contact_profiles,public.pc_contact_profile_audit from public,anon,authenticated,service_role;
grant select,insert,update on public.pc_contact_profiles to service_role;
grant select,insert on public.pc_contact_profile_audit to service_role;
create function public.pc_audit_contact_profile() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  insert into public.pc_contact_profile_audit(phone,version,actor,event)
  values(new.phone,new.version,new.updated_by,TG_OP);
  return new;
end; $$;
revoke all on function public.pc_audit_contact_profile() from public,anon,authenticated;
grant execute on function public.pc_audit_contact_profile() to service_role;
create trigger pc_profile_audit after insert or update on public.pc_contact_profiles
for each row execute function public.pc_audit_contact_profile();
