-- Backup diário da coleção (rode uma vez no Supabase: SQL Editor → New query → colar → Run)
-- Toda madrugada (03:00 de Brasília) guarda uma cópia de cada coleção e apaga as cópias com mais de 7 dias.

create extension if not exists pg_cron;

create table if not exists public.colecao_backup (
  id bigserial primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  data jsonb not null,
  version integer,
  created_at timestamptz not null default now()
);
create index if not exists colecao_backup_user_data on public.colecao_backup (user_id, created_at desc);

-- cada conta só enxerga os próprios backups (o app só lê; quem grava é o agendamento)
alter table public.colecao_backup enable row level security;
drop policy if exists "ler os proprios backups" on public.colecao_backup;
create policy "ler os proprios backups" on public.colecao_backup for select using (auth.uid() = user_id);

create or replace function public.backup_diario() returns void
language sql security definer set search_path = public as $$
  insert into public.colecao_backup (user_id, data, version)
    select user_id, data, version from public.colecao;
  delete from public.colecao_backup where created_at < now() - interval '7 days 1 hour';
$$;

-- agenda: 06:00 UTC = 03:00 em Brasília (refaz o agendamento se já existir)
select cron.unschedule('backup-diario-colecao') where exists (select 1 from cron.job where jobname = 'backup-diario-colecao');
select cron.schedule('backup-diario-colecao', '0 6 * * *', $$select public.backup_diario()$$);

-- primeira cópia agora
select public.backup_diario();
