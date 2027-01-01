# Storefront drafts

The **Storefront** tab on an item edits local customer-facing copy. It is
available to owners and admins in an enabled store. Staff, read-only users
and support sessions do not have this editor. No Shopify connection or
publication permission is required. Existing exports, POS records, notes,
labels, prices, agreements and original photos are independent of the draft.

## Operator controls

Hosted and self-hosted installations use the same procedure. Apply the
storefront draft and activation migrations and install the matching application with
intake enabled. No stores are enrolled by default. The application omits
the tab when the read command is absent or the store is disabled.

Use a trusted database operator session for the following commands. Bind
the intended tenant ID and language. Do not grant the application direct
table access. Example activation for one store:

```sql
insert into komisio_private.storefront_pilots (tenant_id, fallback)
values (:tenant, :language);
```

Choose the language for missing values before onboarding. The default is
Swedish. The available codes are `sv`, `de`, `en`, `no`, `dk`, `fi`, `es` and
`it`. Changing the default can change how a draft reads. Pause first and
review the effect with the store before enabling it again.

To pause or roll back the editor, remove only that store's grant.

```sql
delete from komisio_private.storefront_pilots where tenant_id = :tenant;
```

An already open tab may still show its local text until reloaded. Further
saves are denied. Retain the version history. Reinsert the grant with the
original fallback to resume. To recover earlier wording, compare the
authorized versions and submit the selected changes as a new version.
Never edit a historical row.

## Editing and recovery

Select a language, edit one or more translations and save the draft. The
German preview shows which fields use the store's base language. On a
phone, use the preview button to switch views. No text is automatically
translated, generated or sent to an external service. For optional
[photo suggestions](STOREFRONT-SUGGESTIONS.md), a separate operator
grant and explicit request are required.

A missing translation uses the corresponding base-language field. Clearing
it suppresses that fallback. Choose **Use base language** to restore it.
An omitted field in a save request stays unchanged. The database applies
all submitted languages together. Alt text belongs to a specific photo ID,
never its position. Removed photos retain their wording only in history.

The editor accepts plain text. Maximum lengths are 255 for the title,
5,000 for the description, 120 for brand and condition, 80 for size, 250
for material and each image description, 70 for SEO title and 160 for
SEO description. Only the product description accepts line breaks.
Enter up to 20 unique comma-separated tags of 60 characters each.

Every save checks the active store, draft version, photo revision and
activation. A fallback change or restart requires a fresh read. A second writer cannot silently overwrite a newer version.
Copy any local edits before loading the latest version and applying them
again. If a response was lost, retry the same request in the open tab.
Leaving the page can discard unsaved changes.

## Checks before rollout

Verify the grant with an owner and an admin and confirm denial with a
staff account and another store. Check the German preview, photo text,
lost responses and two simultaneous editing sessions. Verify that label,
price, internal note and agreement evidence are unchanged. Test pause and
resume. Use a phone and a desktop browser for final visual and accessibility
checks. The browser suite uses simulated viewports. No Shopify write,
physical POS device or live payment is part of this feature.
