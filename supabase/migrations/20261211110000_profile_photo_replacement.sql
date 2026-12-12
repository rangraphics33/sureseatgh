-- Permit account owners to remove only their own old private profile photos.

begin;

drop policy if exists sureseat_private_buckets_delete_guard on storage.objects;
create policy sureseat_private_buckets_delete_guard
on storage.objects as restrictive for delete to public
using (
  bucket_id not in ('identity-documents', 'driver-documents', 'profile-photos')
  or (
    bucket_id = 'profile-photos'
    and auth.role() = 'authenticated'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
);

create policy profile_photos_delete_owner
on storage.objects for delete to authenticated
using (
  bucket_id = 'profile-photos'
  and (storage.foldername(name))[1] = auth.uid()::text
);

commit;
