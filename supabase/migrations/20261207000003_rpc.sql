-- Draft + first version reference each other (deferred FK), so they are created together.
create or replace function public.create_draft_with_version(draft jsonb, version jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into public.drafts (id, email_id, business_id, current_version_id, review_category, review_checklist, uncertainties, missing_information, suggested_next_steps, quotation_id)
  values ((draft->>'id')::uuid, (draft->>'email_id')::uuid, (draft->>'business_id')::uuid, (draft->>'current_version_id')::uuid,
          (draft->>'review_category')::public.review_category, coalesce(draft->'review_checklist','[]'::jsonb),
          array(select jsonb_array_elements_text(coalesce(draft->'uncertainties','[]'::jsonb))),
          array(select jsonb_array_elements_text(coalesce(draft->'missing_information','[]'::jsonb))),
          array(select jsonb_array_elements_text(coalesce(draft->'suggested_next_steps','[]'::jsonb))),
          nullif(draft->>'quotation_id','')::uuid);
  insert into public.draft_versions (id, draft_id, version, author, final, content_hash, blocks, warnings)
  values ((version->>'id')::uuid, (version->>'draft_id')::uuid, (version->>'version')::int, version->>'author', version->'final', version->>'content_hash',
          array(select jsonb_array_elements_text(coalesce(version->'blocks','[]'::jsonb))),
          array(select jsonb_array_elements_text(coalesce(version->'warnings','[]'::jsonb))));
end $$;
-- Service role only (Edge Functions).
revoke all on function public.create_draft_with_version(jsonb, jsonb) from public, anon, authenticated;
