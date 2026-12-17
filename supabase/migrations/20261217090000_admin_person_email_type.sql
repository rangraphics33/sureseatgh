begin;

-- Keep the deployed authorization checks, owner and grants intact.
do $fix$
declare
  original text := pg_get_functiondef('public.admin_get_transport_person_detail(uuid,text)'::regprocedure);
  before_cast constant text := 'select p.id, u.email, p.full_name';
  after_cast constant text := 'select p.id, u.email::text, p.full_name';
begin
  if strpos(original, after_cast) > 0 then return; end if;
  if array_length(string_to_array(original, before_cast), 1) is distinct from 2 then
    raise exception 'Unexpected person detail function. Review before migrating.';
  end if;
  execute replace(original, before_cast, after_cast);
end
$fix$;

commit;
