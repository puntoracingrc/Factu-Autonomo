-- Extend the private archive atomically. No object, owner, ACL or expense changes.
do $$
declare
  added constant text[] := array[
    'application/vnd.oasis.opendocument.text',
    'application/vnd.oasis.opendocument.spreadsheet',
    'application/xml'
  ];
begin
  perform set_config('lock_timeout', '3s', true);
  update storage.buckets
    set allowed_mime_types = allowed_mime_types || array(
      select mime from unnest(added) as mime where not (mime = any(allowed_mime_types))
    )
    where id = 'factu-expense-originals' and public is false
      and file_size_limit = 4194304 and allowed_mime_types is not null;
  if not found then
    raise exception 'EXPENSE_ORIGINAL_BUCKET_CONFIGURATION_MISMATCH';
  end if;

  alter table public.expense_original_files
    drop constraint expense_original_files_mime_type_check,
    add constraint expense_original_files_mime_type_check check (mime_type in (
      'application/pdf','image/png','image/jpeg','image/webp','image/gif',
      'application/msword','application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.oasis.opendocument.text',
      'application/vnd.oasis.opendocument.spreadsheet',
      'application/xml'
    ));
end $$;
