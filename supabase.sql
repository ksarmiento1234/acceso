-- =====================================================================
--  Base de datos para el sistema de acceso (Supabase, plan gratuito)
--  1) Cambia el correo de abajo por el correo del administrador.
--  2) Pega todo en Supabase → SQL Editor → Run.
-- =====================================================================

-- Correo del único administrador autorizado a escribir
create or replace function es_admin() returns boolean
language sql stable as $$
  select coalesce(auth.jwt() ->> 'email', '') = 'CORREO_DEL_ADMIN@ejemplo.com'
$$;

-- Claves públicas del administrador (no son secretas)
create table if not exists config (
  id int primary key default 1 check (id = 1),
  admin_sign_pub text not null,
  admin_ecdh_pub text not null,
  actualizado timestamptz default now()
);

-- Solicitudes de acceso (contenido cifrado: solo el admin puede leerlo)
create table if not exists solicitudes (
  id uuid primary key default gen_random_uuid(),
  uid text not null unique check (length(uid) = 16),
  sobre text not null check (length(sobre) < 200000),
  creado timestamptz default now()
);

-- Estado de cada solicitud (firmado por el admin, sin datos personales)
create table if not exists estados (
  uid text primary key,
  dato text not null,
  firma text not null
);

-- Lista de autorizados (cifrada y firmada por el admin)
create table if not exists lista (
  id int primary key default 1 check (id = 1),
  version bigint not null,
  datos text not null,
  firma text not null,
  actualizado timestamptz default now()
);

alter table config      enable row level security;
alter table solicitudes enable row level security;
alter table estados     enable row level security;
alter table lista       enable row level security;

-- Lectura pública de lo que no es secreto o va cifrado/firmado
drop policy if exists "config_leer" on config;
create policy "config_leer" on config for select using (true);
drop policy if exists "estados_leer" on estados;
create policy "estados_leer" on estados for select using (true);
drop policy if exists "lista_leer" on lista;
create policy "lista_leer" on lista for select using (true);

-- Cualquiera puede ENVIAR una solicitud, pero no leer las de otros
drop policy if exists "sol_enviar" on solicitudes;
create policy "sol_enviar" on solicitudes for insert with check (true);

-- Solo el administrador escribe y lee solicitudes
drop policy if exists "sol_admin" on solicitudes;
create policy "sol_admin" on solicitudes for all using (es_admin()) with check (es_admin());
drop policy if exists "config_admin" on config;
create policy "config_admin" on config for all using (es_admin()) with check (es_admin());
drop policy if exists "estados_admin" on estados;
create policy "estados_admin" on estados for all using (es_admin()) with check (es_admin());
drop policy if exists "lista_admin" on lista;
create policy "lista_admin" on lista for all using (es_admin()) with check (es_admin());

-- Permisos de la API (por si tu proyecto no los da automáticamente)
grant usage on schema public to anon, authenticated;
grant select on config, estados, lista to anon, authenticated;
grant insert on solicitudes to anon, authenticated;
grant select, insert, update, delete on config, solicitudes, estados, lista to authenticated;
