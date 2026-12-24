create index if not exists vydaj_jedal_scan_lookup_idx
  on public.vydaj_jedal(user_id, datum, typ_jedla, issued_at desc)
  where status = 'VYDANE';

create index if not exists vydaj_jedal_bulk_scan_lookup_idx
  on public.vydaj_jedal(datum, typ_jedla, user_id)
  where status = 'VYDANE';

create index if not exists vyber_jedal_scan_lookup_idx
  on public.vyber_jedal(user_id, datum, typ_jedla);

create index if not exists group_members_scan_user_idx
  on public.group_members(user_id, group_id)
  include (role);

create index if not exists hromadny_vydaj_polozky_scan_user_idx
  on public.hromadny_vydaj_polozky(user_id, status);

create index if not exists hromadny_vydaj_polozky_scan_issue_idx
  on public.hromadny_vydaj_polozky(hromadny_vydaj_id, status);
