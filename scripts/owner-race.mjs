import {
  prepareStoreUpgrade,
  verifyStoreUpgrade,
} from './two-store-regression.mjs'
import { raceInlinePrice } from './inline-price-race.mjs'
import { raceExternalRequests } from './external-item-request-race.mjs'
import { raceExternalOffers } from './external-item-offer-race.mjs'
import { raceCentralFixedPrice } from './central-fixed-price-race.mjs'
import { raceExternalPhotoAI } from './external-photo-ai-race.mjs'
import { raceGuestPhotoAI } from './guest-photo-ai-race.mjs'
import { raceItemRegistration } from './item-registration-race.mjs'
import { raceLabelFields } from './label-fields-race.mjs'
import { raceSalePayment } from './sale-payment-race.mjs'
import { raceRegistrationCategory } from './registration-category-race.mjs'
import { raceCatalogReadiness } from './catalog-readiness-race.mjs'
import { raceItemCollection } from './item-collection-race.mjs'
import {
  prepareRegistrationCategories,
  verifyRegistrationCategories,
} from './registration-category-backfill-fixture.mjs'
import {
  raceSellerSubmission,
  raceSellerAI,
} from './seller-submission-race.mjs'
import { raceConsignmentFees } from './consignment-fee-race.mjs'
import { raceAccountingAssistance } from './accounting-assistance-race.mjs'
import { raceAgreementAssistance } from './agreement-assistance-race.mjs'
import { raceSellerAgreement } from './seller-agreement-race.mjs'
import { raceSellerRegistration } from './seller-registration-race.mjs'
import { raceStocktake } from './stocktake-race.mjs'
import { raceDayCloseAutomation } from './day-close-automation-race.mjs'
import { racePayoutConfirmation } from './payout-confirmation-race.mjs'
import { raceBagProcessing } from './bag-processing-race.mjs'
import { raceShopifySettings } from './shopify-settings-race.mjs'
import { raceShopifyPrivacy } from './shopify-privacy-race.mjs'
import { raceStoreCreation } from './store-creation-race.mjs'
import { raceHostSupport } from './host-support-race.mjs'
import { raceAccountDeletion } from './account-deletion-race.mjs'
import { raceMarketingConsent } from './marketing-consent-race.mjs'
import { raceStoreMailAuto } from './store-mail-auto-race.mjs'
import { raceStoreMail } from './store-mail-race.mjs'
import { raceSellerProfile } from './seller-profile-race.mjs'
import { raceSellerPrivacy } from './seller-privacy-race.mjs'
import { raceStoreWorkflow } from './store-workflow-race.mjs'
import { raceSellerActivation } from './seller-activation-race.mjs'
import { raceInventoryImport } from './inventory-import-race.mjs'
import { racePosImport } from './pos-import-race.mjs'
import { raceZettleStock } from './zettle-stock-race.mjs'
import { raceFortnoxSend } from './fortnox-send-race.mjs'
import { raceEconomicSend } from './economic-send-race.mjs'
import { raceZettleImage } from './zettle-image-race.mjs'
import { raceZettlePull } from './zettle-pull-race.mjs'
import { raceSellerPayout } from './seller-payout-race.mjs'
import { raceStorePolicy } from './store-policy-race.mjs'
import { raceStoreGuide } from './store-guide-race.mjs'
import { raceHelpFeedback } from './help-feedback-race.mjs'
import { racePayPalCredentials } from './paypal-credentials-race.mjs'
import { raceLabelPrintRule } from './label-print-rule-race.mjs'
import { raceWeblinkQueue } from './weblink-queue-race.mjs'
import { raceCatalogueDeletion } from './catalogue-deletion-race.mjs'
import { raceCatalogueEditing } from './catalogue-editing-race.mjs'
import {
  prepareCategoryBackfill,
  verifyCategoryBackfill,
} from './catalogue-backfill-fixture.mjs'
import { raceAcceptance, raceStagedAcceptance } from './acceptance-race.mjs'
import pg from 'pg'
import {
  prepareStoreItemTypes,
  verifyStoreItemTypes,
} from './store-item-types-backfill-fixture.mjs'
import { randomUUID } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { setTimeout as pause } from 'node:timers/promises'
// Every run owns a separate disposable database. No tenant in the development database is touched.
const connectionString =
  process.env.TEST_DATABASE_URL ??
  'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
const parsed = new URL(connectionString)
if (!['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname))
  throw new Error('Concurrency test requires a local database')
const database = `komisio_race_${randomUUID().replaceAll('-', '')}`
if (!/^komisio_race_[a-f0-9]{32}$/.test(database))
  throw new Error('Invalid disposable database name')
const admin = new pg.Client({ connectionString })
await admin.connect()
const clients = []
try {
  await admin.query(`create database "${database}"`)
  parsed.pathname = `/${database}`
  const setup = new pg.Client({ connectionString: parsed.toString() })
  clients.push(setup)
  await setup.connect()
  await setup.query(`create schema extensions;
 create extension if not exists pgcrypto with schema extensions;
 grant usage on schema extensions to authenticated,anon;
 create schema auth;
 create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,deleted_at timestamptz,is_anonymous boolean default false,
  encrypted_password text,raw_user_meta_data jsonb,raw_app_meta_data jsonb,recovery_token text,recovery_sent_at timestamptz,phone text,phone_confirmed_at timestamptz);
 create table auth.mfa_factors(user_id uuid,status text,id uuid primary key default gen_random_uuid(),factor_type text);
 -- Identity lookup used by deletion requests; real Auth behavior is covered by pgTAP/browser tests.
 create table auth.identities(id uuid primary key default gen_random_uuid(),user_id uuid references auth.users(id) on delete cascade,provider text not null,identity_data jsonb);
 create type auth.aal_level as enum ('aal1','aal2','aal3');
 create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id),
  not_after timestamptz,aal auth.aal_level,factor_id uuid);
 create table auth.mfa_amr_claims(id uuid primary key,session_id uuid references auth.sessions(id),authentication_method text,created_at timestamptz,updated_at timestamptz);
 create function auth.jwt() returns jsonb language sql stable as 'select coalesce(nullif(current_setting(''request.jwt.claims'',true),'''')::jsonb,''{}''::jsonb)';
 create function auth.uid() returns uuid language sql stable as 'select (auth.jwt()->>''sub'')::uuid';
 grant usage on schema auth to authenticated;
 -- Minimal Storage metadata contract for engine concurrency tests; real Storage is tested separately.
 create schema storage;
 create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
 create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text references storage.buckets(id),name text,owner_id text,metadata jsonb,unique(bucket_id,name));
 alter table storage.objects enable row level security;
 grant usage on schema storage to authenticated,anon;
 grant select,insert,update,delete on storage.objects to authenticated;
 grant select on storage.buckets to authenticated;`)
  const regressionDb = { setup, connectionString: parsed.toString() }
  let baseline
  for (const file of (
    await readdir(new URL('../supabase/migrations/', import.meta.url))
  ).sort()) {
    if (file === '20270101203000_registration_notices.sql')
      baseline = await prepareStoreUpgrade(regressionDb)
    const backfill =
      file === '20261018120000_edit_item_catalogue.sql'
        ? await prepareCategoryBackfill(setup)
        : null
    const registrationCategories =
      file === '20261026090000_registration_categories.sql'
        ? await prepareRegistrationCategories(setup)
        : null
    const storeItemTypes =
      file === '20261027120000_store_owned_item_types.sql'
        ? await prepareStoreItemTypes(setup)
        : null
    const sql = (
      await readFile(
        new URL(`../supabase/migrations/${file}`, import.meta.url),
        'utf8',
      )
    ).replaceAll('\r\n', '\n')
    // pg_cron can only load in the primary database. Record registrations
    // locally without running background workers. pgTAP checks the real jobs.
    await setup.query(
      file === '20261220090100_finds_expiry.sql'
        ? sql.replace(
            'create extension if not exists pg_cron;',
            `create schema cron;
             create table cron.job(jobid bigint generated always as identity primary key,
               jobname text unique not null, schedule text not null, command text not null);
             create function cron.schedule(text,text,text) returns bigint language sql as
               'insert into cron.job(jobname,schedule,command) values ($1,$2,$3) returning jobid';`,
          )
        : sql,
    )
    if (backfill) await verifyCategoryBackfill(setup, backfill)
    if (registrationCategories)
      await verifyRegistrationCategories(setup, registrationCategories)
    if (storeItemTypes) {
      await verifyStoreItemTypes(setup, storeItemTypes)
      await setup.query(
        await readFile(
          new URL(`../supabase/migrations/${file}`, import.meta.url),
          'utf8',
        ),
      )
      await verifyStoreItemTypes(setup, storeItemTypes)
      await setup.query('drop table public.type_migration_fixture_settings')
    }
  }
  if (!baseline) throw new Error('Missing store upgrade baseline')
  await verifyStoreUpgrade(regressionDb, baseline)
  await raceConsignmentFees({ setup, connectionString: parsed.toString() })
  await raceExternalRequests({ setup, connectionString: parsed.toString() })
  await raceExternalOffers({ setup, connectionString: parsed.toString() })
  await raceCentralFixedPrice({ setup, connectionString: parsed.toString() })
  await raceExternalPhotoAI({ setup, connectionString: parsed.toString() })
  await raceGuestPhotoAI({ setup, connectionString: parsed.toString() })
  await raceRegistrationCategory({ setup, connectionString: parsed.toString() })
  await raceCatalogReadiness({ setup, connectionString: parsed.toString() })
  await raceItemCollection({ setup, connectionString: parsed.toString() })
  await raceWeblinkQueue({ setup, connectionString: parsed.toString() })
  await raceStoreWorkflow({ setup, connectionString: parsed.toString() })
  await raceAgreementAssistance({ setup, connectionString: parsed.toString() })
  await raceAccountingAssistance({ setup, connectionString: parsed.toString() })
  await raceSellerAgreement({ setup, connectionString: parsed.toString() })
  await raceStoreMailAuto({ setup, connectionString: parsed.toString() })
  await raceSellerRegistration({ setup, connectionString: parsed.toString() })
  await raceSellerActivation({ setup, connectionString: parsed.toString() })
  await raceInventoryImport({ setup, connectionString: parsed.toString() })
  await racePosImport({ setup, connectionString: parsed.toString() })
  await raceBagProcessing({ setup, connectionString: parsed.toString() })
  await raceStocktake({ setup, connectionString: parsed.toString() })
  await raceDayCloseAutomation({ setup, connectionString: parsed.toString() })
  await racePayoutConfirmation({ setup, connectionString: parsed.toString() })
  await raceSalePayment({ setup, connectionString: parsed.toString() })
  await raceZettleStock({ setup, connectionString: parsed.toString() })
  await raceZettleImage({ setup, connectionString: parsed.toString() })
  await raceZettlePull({ setup, connectionString: parsed.toString() })
  await raceFortnoxSend({ setup, connectionString: parsed.toString() })
  await raceEconomicSend({ setup, connectionString: parsed.toString() })
  await raceFortnoxSend({
    setup,
    connectionString: parsed.toString(),
    automation: true,
  })
  await raceSellerPayout({ setup, connectionString: parsed.toString() })
  const u1 = randomUUID(),
    u2 = randomUUID(),
    tenant = randomUUID()
  await setup.query(
    'insert into auth.users values($1,$2,now()),($3,$4,now())',
    [u1, 'a@example.test', u2, 'b@example.test'],
  )
  await setup.query(
    'insert into tenants(id,slug,name,created_by) values($1,$2,$3,$4)',
    [tenant, 'race', 'Race', u1],
  )
  await setup.query(
    "insert into tenant_members(tenant_id,user_id,role) values($1,$2,'owner')",
    [tenant, u2],
  )
  const sessions = await Promise.all(
    [u1, u2].map(async (uid, index) => {
      const c = new pg.Client({
        connectionString: parsed.toString(),
        application_name: `owner_race_${index}`,
      })
      clients.push(c)
      await c.connect()
      await c.query('set role authenticated')
      await c.query("select set_config('request.jwt.claims',$1,false)", [
        JSON.stringify({ sub: uid, role: 'authenticated' }),
      ])
      return { c, uid }
    }),
  )
  await raceHostSupport({ setup, connectionString: parsed.toString() })
  await raceAccountDeletion({ setup, connectionString: parsed.toString() })
  await raceStoreCreation({ setup, sessions })
  await raceMarketingConsent({ setup, sessions })
  await raceStoreMail({ setup, sessions, tenant })
  await raceStorePolicy({ setup, sessions, tenant })
  await raceStoreGuide({ setup, sessions, tenant })
  await raceHelpFeedback({ setup, sessions, tenant })
  await raceSellerSubmission({ setup, sessions, tenant })
  await raceSellerAI({ setup, sessions, tenant })
  await racePayPalCredentials({ setup, sessions, tenant })
  await raceShopifySettings({ setup, sessions, tenant })
  await raceShopifyPrivacy({ setup, sessions, tenant })
  await raceSellerProfile({ setup, sessions, tenant })
  await raceSellerPrivacy({ setup, sessions, tenant })
  await raceLabelFields({ setup, sessions, tenant })
  await raceInlinePrice({ setup, sessions })
  await raceItemRegistration({ setup, sessions })
  await raceLabelPrintRule({ setup, sessions, tenant })
  await raceCatalogueDeletion({ setup, sessions, tenant })
  await raceCatalogueEditing({ setup, sessions, tenant })
  await setup.query('begin')
  await setup.query('select id from tenants where id=$1 for update', [tenant])
  const attempts = sessions.map(async ({ c, uid }) => {
    try {
      await c.query('begin')
      await c.query("select change_member($1,$2,'staff')", [tenant, uid])
      await c.query('commit')
      return 'changed'
    } catch (e) {
      await c.query('rollback')
      if (e.message.includes('last owner')) return 'blocked'
      throw e
    }
  })
  let waiting = 0
  for (let i = 0; i < 100; i++) {
    const { rows } = await setup.query(
      "select count(*)::int as waiting from pg_stat_activity where application_name like 'owner_race_%' and wait_event_type='Lock'",
    )
    waiting = rows[0].waiting
    if (waiting === 2) break
    await pause(20)
  }
  await setup.query('commit')
  const results = await Promise.all(attempts)
  const { rows } = await setup.query(
    "select count(*)::int as owners from tenant_members where tenant_id=$1 and role='owner'",
    [tenant],
  )
  if (
    waiting !== 2 ||
    results.filter((r) => r === 'changed').length !== 1 ||
    rows[0].owners !== 1
  )
    throw new Error(
      `Owner invariant failed: ${JSON.stringify({ waiting, results, owners: rows[0].owners })}`,
    )
  console.log(
    'PASS: two non-superuser sessions raced; one change succeeded, one was blocked, one owner remains.',
  )
  // Two browser retries by the same actor must resolve one custody event.
  const seller = randomUUID(),
    bag = randomUUID()
  for (const { c } of sessions) {
    await c.query("select set_config('request.jwt.claims',$1,false)", [
      JSON.stringify({ sub: u1, role: 'authenticated' }),
    ])
  }
  await sessions[0].c.query(
    "select register_seller($1,$2,'Race seller','seller@example.test','')",
    [tenant, seller],
  )
  await setup.query('begin')
  await setup.query('select id from tenants where id=$1 for update', [tenant])
  const receipts = sessions.map(({ c }) =>
    c.query("select receive_bag($1,$2,$3,'Concurrent bag') as id", [
      tenant,
      bag,
      seller,
    ]),
  )
  let receiptWaiting = 0
  for (let i = 0; i < 100; i++) {
    const result = await setup.query(
      "select count(*)::int as waiting from pg_stat_activity where application_name like 'owner_race_%' and wait_event_type='Lock'",
    )
    receiptWaiting = result.rows[0].waiting
    if (receiptWaiting === 2) break
    await pause(20)
  }
  await setup.query('commit')
  const receiptResults = await Promise.all(receipts)
  const evidence = await setup.query(
    "select (select count(*) from bag_receipts where id=$1)::int as bags, (select count(*) from access_events where target_id=$1 and action='bag.received')::int as events",
    [bag],
  )
  if (
    receiptWaiting !== 2 ||
    receiptResults.some((r) => r.rows[0].id !== bag) ||
    evidence.rows[0].bags !== 1 ||
    evidence.rows[0].events !== 1
  )
    throw new Error(
      'Concurrent receipt replay duplicated or lost custody evidence',
    )
  console.log(
    'PASS: two authenticated receipt requests raced; one bag and one audit event persisted.',
  )
  const ownerResult = await setup.query(
    "select user_id from tenant_members where tenant_id=$1 and role='owner'",
    [tenant],
  )
  const publishingActor = ownerResult.rows[0].user_id
  for (const { c } of sessions)
    await c.query("select set_config('request.jwt.claims',$1,false)", [
      JSON.stringify({ sub: publishingActor, role: 'authenticated' }),
    ])
  const agreement1 = randomUUID(),
    racingBag = randomUUID()
  await setup.query('begin')
  await setup.query('select id from tenants where id=$1 for update', [tenant])
  const publish = sessions[0].c.query(
    "select publish_seller_agreement($1,$2,null,'Test','Fictional test','sv',true)",
    [tenant, agreement1],
  )
  const receiveDuringPublish = sessions[1].c
    .query(
      "select receive_bag_with_agreement($1,$2,$3,'Racing publication',null)",
      [tenant, racingBag, seller],
    )
    .then(
      () => 'received',
      (e) => {
        if (e.message.includes('AGREEMENT_CHANGED')) return 'changed'
        throw e
      },
    )
  let agreementWaiting = 0
  for (let i = 0; i < 100; i++) {
    const result = await setup.query(
      "select count(*)::int as waiting from pg_stat_activity where application_name like 'owner_race_%' and wait_event_type='Lock'",
    )
    agreementWaiting = result.rows[0].waiting
    if (agreementWaiting === 2) break
    await pause(20)
  }
  await setup.query('commit')
  await publish
  const receivingOutcome = await receiveDuringPublish
  const racingEvidence = await setup.query(
    'select agreement_version_id from bag_receipts where id=$1',
    [racingBag],
  )
  if (
    agreementWaiting !== 2 ||
    (receivingOutcome === 'changed' && racingEvidence.rowCount !== 0) ||
    (receivingOutcome === 'received' &&
      (racingEvidence.rowCount !== 1 ||
        racingEvidence.rows[0].agreement_version_id !== null))
  )
    throw new Error(
      'Receipt crossed an inconsistent agreement publication boundary',
    )
  const publicationResults = await Promise.all(
    sessions.map(({ c }) =>
      c
        .query(
          "select publish_seller_agreement($1,$2,$3,'Next','Fictional next','en',false)",
          [tenant, randomUUID(), agreement1],
        )
        .then(
          () => 'published',
          (e) => {
            if (e.message.includes('AGREEMENT_CHANGED')) return 'changed'
            throw e
          },
        ),
    ),
  )
  const versions = await setup.query(
    'select count(*)::int as count from seller_agreement_versions where tenant_id=$1',
    [tenant],
  )
  if (
    publicationResults.filter((r) => r === 'published').length !== 1 ||
    versions.rows[0].count !== 2
  )
    throw new Error('Concurrent publications overwrote an unreviewed version')
  console.log(
    'PASS: publication and receipt serialize; concurrent publishers cannot silently replace each other.',
  )
  const receptionId = randomUUID()
  await sessions[0].c.query('select create_reception_session($1,$2,$3)', [
    tenant,
    receptionId,
    seller,
  ])
  const receptionSources = JSON.stringify([
    {
      id: randomUUID(),
      kind: 'observation',
      reference: 'Synthetic race',
      observation: 'Blue jacket',
    },
  ])
  const raceSources = await Promise.all(
    sessions.map(({ c }) =>
      c
        .query('select save_reception_sources($1,$2,$3,0,$4::jsonb)', [
          tenant,
          randomUUID(),
          receptionId,
          receptionSources,
        ])
        .then(
          () => 'saved',
          (e) => {
            if (e.message.includes('RECEPTION_CHANGED')) return 'stale'
            throw e
          },
        ),
    ),
  )
  if (
    raceSources.filter((r) => r === 'saved').length !== 1 ||
    raceSources.filter((r) => r === 'stale').length !== 1
  )
    throw new Error('Reception race did not reject stale snapshot')
  const receptionRequest = randomUUID()
  const receptionRetry = await Promise.all(
    sessions.map(({ c }) =>
      c.query('select save_reception_sources($1,$2,$3,1,$4::jsonb) as id', [
        tenant,
        receptionRequest,
        receptionId,
        receptionSources,
      ]),
    ),
  )
  const receptionCount = (
    await setup.query(
      'select count(*)::int as count from reception_source_revisions where session_id=$1',
      [receptionId],
    )
  ).rows[0].count
  if (
    receptionCount !== 2 ||
    receptionRetry.some((r) => r.rows[0].id !== receptionRequest)
  )
    throw new Error('Reception replay duplicated history')
  console.log(
    'PASS: concurrent reception snapshots reject stale writes; identical retries persist once.',
  )

  const reviewSources = [
    {
      id: randomUUID(),
      kind: 'price-evidence',
      reference: 'TEST appraisal',
      observation: 'Fictional price',
    },
  ]
  await sessions[0].c.query(
    'select save_reception_sources($1,$2,$3,2,$4::jsonb)',
    [tenant, randomUUID(), receptionId, JSON.stringify(reviewSources)],
  )
  const reviewTerms = (
    await setup.query(
      'select id from seller_agreement_versions where tenant_id=$1 order by version desc limit 1',
      [tenant],
    )
  ).rows[0].id
  const suggestions = JSON.stringify({
    attributes: [
      {
        slug: 'description',
        definitionVersion: 1,
        value: 'TEST garment',
        sourceIds: [reviewSources[0].id],
        certainty: 'observed',
      },
    ],
    price: {
      currency: 'SEK',
      amount: '250.00',
      rationale: 'TEST only',
      sourceIds: [reviewSources[0].id],
    },
    questions: [],
  })
  const expiry = new Date(Date.now() + 3600000).toISOString()
  const reviewRace = await Promise.all(
    sessions.map(({ c }) =>
      c
        .query(
          'select publish_reception_review($1,$2,$3,3,null,$4,$5::jsonb,$6)',
          [tenant, randomUUID(), receptionId, reviewTerms, suggestions, expiry],
        )
        .then(
          () => 'published',
          (e) => {
            if (e.message.includes('RECEPTION_REVIEW_CHANGED')) return 'stale'
            throw e
          },
        ),
    ),
  )
  if (
    reviewRace.filter((r) => r === 'published').length !== 1 ||
    reviewRace.filter((r) => r === 'stale').length !== 1
  )
    throw new Error('Review publishers overwrote unreviewed state')
  const previousReview = (
    await setup.query(
      'select id from reception_reviews_current where session_id=$1',
      [receptionId],
    )
  ).rows[0].id
  const reviewRequest = randomUUID()
  const reviewRetries = await Promise.all(
    sessions.map(({ c }) =>
      c.query(
        'select publish_reception_review($1,$2,$3,3,$4,$5,$6::jsonb,$7) as id',
        [
          tenant,
          reviewRequest,
          receptionId,
          previousReview,
          reviewTerms,
          suggestions,
          expiry,
        ],
      ),
    ),
  )
  const reviewCount = (
    await setup.query(
      'select count(*)::int as count from reception_reviews where session_id=$1',
      [receptionId],
    )
  ).rows[0].count
  if (
    reviewCount !== 2 ||
    reviewRetries.some((r) => r.rows[0].id !== reviewRequest)
  )
    throw new Error('Review retries duplicated snapshot')
  console.log(
    'PASS: concurrent review publication requires expected previous review; retries persist once.',
  )
  const aiRequest = randomUUID()
  const aiRace = await Promise.all(
    sessions.map(({ c }) =>
      c.query(
        "select reserve_reception_assistance($1,$2,$3,3,'fixture-model','reception-v1') as reserved",
        [tenant, aiRequest, receptionId],
      ),
    ),
  )
  if (aiRace.filter((r) => r.rows[0].reserved).length !== 1)
    throw new Error('Assistance retry reserved more than once')
  const aiLimitRace = await Promise.all(
    sessions.map(({ c }) =>
      c
        .query(
          "select reserve_reception_assistance($1,$2,$3,3,'fixture-model','reception-v1')",
          [tenant, randomUUID(), receptionId],
        )
        .then(
          () => false,
          (e) => {
            if (e.message === 'ASSISTANCE_LIMIT') return true
            throw e
          },
        ),
    ),
  )
  if (!aiLimitRace.every(Boolean))
    throw new Error('Concurrent assistance bypassed cooldown')
  console.log(
    'PASS: assistance request replay reserves once; concurrent new attempts respect tenant cooldown.',
  )
  const sellerUser = randomUUID(),
    accessRequest = randomUUID()
  await setup.query(
    "insert into auth.users(id,email,email_confirmed_at) values($1,'seller@example.test',now())",
    [sellerUser],
  )
  await sessions[0].c.query(
    "select set_reception_access($1,$2,$3,null,encode(sha256(convert_to(repeat('c',64),'UTF8')),'hex'))",
    [tenant, accessRequest, reviewRequest],
  )
  for (const { c } of sessions)
    await c.query("select set_config('request.jwt.claims',$1,false)", [
      JSON.stringify({ sub: sellerUser, role: 'authenticated' }),
    ])
  const decisionRace = await Promise.all(
    sessions.map(({ c }, i) =>
      c
        .query("select respond_to_reception_review(repeat('c',64),$1,$2,$3)", [
          randomUUID(),
          reviewRequest,
          i === 0 ? 'approve' : 'decline',
        ])
        .then(
          () => 'saved',
          (e) => {
            if (e.message.includes('REVIEW_ALREADY_ANSWERED')) return 'answered'
            throw e
          },
        ),
    ),
  )
  if (
    decisionRace.filter((r) => r === 'saved').length !== 1 ||
    decisionRace.filter((r) => r === 'answered').length !== 1
  )
    throw new Error('Conflicting seller decisions both persisted')
  const response = (
    await setup.query(
      'select id,decision from reception_responses where review_id=$1',
      [reviewRequest],
    )
  ).rows[0]
  const responseRetries = await Promise.all(
    sessions.map(({ c }) =>
      c.query(
        "select respond_to_reception_review(repeat('c',64),$1,$2,$3) as id",
        [response.id, reviewRequest, response.decision],
      ),
    ),
  )
  if (responseRetries.some((r) => r.rows[0].id !== response.id))
    throw new Error('Seller decision retry did not resolve original')
  console.log(
    'PASS: concurrent seller approval/decline persists once; same-actor retries return original response.',
  )
  // Two staff approve one agent proposal concurrently; exactly one execution.
  for (const { c } of sessions)
    await c.query("select set_config('request.jwt.claims',$1,false)", [
      JSON.stringify({ sub: publishingActor, role: 'authenticated' }),
    ])
  const proposalId = randomUUID()
  await sessions[0].c.query(
    "select propose_operation($1,$2,'publishReceptionReview',$3::jsonb,'race-agent',now()+interval '1 day')",
    [
      tenant,
      proposalId,
      JSON.stringify({
        sessionId: receptionId,
        sourceRevision: 3,
        previousReviewId: reviewRequest,
        agreementId: reviewTerms,
        expiresAt: expiry,
        suggestions: JSON.parse(suggestions),
      }),
    ],
  )
  await setup.query('begin')
  await setup.query('select id from tenants where id=$1 for update', [tenant])
  const approvals = sessions.map(({ c }) =>
    c
      .query("select decide_operation($1,$2,$3,'approved','')", [
        tenant,
        randomUUID(),
        proposalId,
      ])
      .then(
        () => 'decided',
        (e) => {
          if (e.message.includes('OPERATION_DECIDED')) return 'already'
          throw e
        },
      ),
  )
  let approvalWaiting = 0
  for (let i = 0; i < 100; i++) {
    const result = await setup.query(
      "select count(*)::int as waiting from pg_stat_activity where application_name like 'owner_race_%' and wait_event_type='Lock'",
    )
    approvalWaiting = result.rows[0].waiting
    if (approvalWaiting === 2) break
    await pause(20)
  }
  await setup.query('commit')
  const approvalResults = await Promise.all(approvals)
  const decisionState = await setup.query(
    'select (select count(*) from operation_decisions where operation_id=$1)::int decisions,(select outcome from operation_decisions where operation_id=$1) outcome,(select count(*) from reception_reviews where session_id=$2)::int reviews',
    [proposalId, receptionId],
  )
  if (
    approvalWaiting !== 2 ||
    approvalResults.filter((r) => r === 'decided').length !== 1 ||
    approvalResults.filter((r) => r === 'already').length !== 1 ||
    decisionState.rows[0].decisions !== 1 ||
    decisionState.rows[0].outcome !== 'executed' ||
    decisionState.rows[0].reviews !== 3
  )
    throw new Error(
      `Concurrent approvals executed a proposal more than once: ${JSON.stringify({ approvalWaiting, approvalResults, state: decisionState.rows[0] })}`,
    )
  const decisionId = (
    await setup.query(
      'select id from operation_decisions where operation_id=$1',
      [proposalId],
    )
  ).rows[0].id
  const decisionRetries = await Promise.all(
    sessions.map(({ c }) =>
      c.query("select decide_operation($1,$2,$3,'approved','') as id", [
        tenant,
        decisionId,
        proposalId,
      ]),
    ),
  )
  if (decisionRetries.some((r) => r.rows[0].id !== decisionId))
    throw new Error('Decision retry did not resolve the original decision')
  console.log(
    'PASS: concurrent approvals of one staged proposal execute once; identical decision retries resolve the original.',
  )
  await raceAcceptance({ setup, sessions, tenant, actor: publishingActor })
  await raceStagedAcceptance({
    setup,
    sessions,
    tenant,
    // The owner race decides who stays owner; the other member proposes so the approver differs.
    proposer: [u1, u2].find((u) => u !== publishingActor),
    approver: publishingActor,
  })
  // A seller read must not wait for the tenant lock; the seller response must.
  await sessions[0].c.query(
    "select set_reception_access($1,$2,$3,null,encode(sha256(convert_to(repeat('e',64),'UTF8')),'hex'))",
    [tenant, randomUUID(), proposalId],
  )
  for (const { c } of sessions)
    await c.query("select set_config('request.jwt.claims',$1,false)", [
      JSON.stringify({ sub: sellerUser, role: 'authenticated' }),
    ])
  await setup.query('begin')
  await setup.query('select id from tenants where id=$1 for update', [tenant])
  const readWhileLocked = await Promise.race([
    sessions[0].c
      .query("select read_seller_review(repeat('e',64)) as review")
      .then((r) =>
        r.rows[0].review.reviewId === proposalId ? 'read' : 'wrong',
      ),
    pause(3000).then(() => 'blocked'),
  ])
  const respondWhileLocked = sessions[1].c
    .query(
      "select respond_to_reception_review(repeat('e',64),$1,$2,'approve')",
      [randomUUID(), proposalId],
    )
    .then(() => 'responded')
  let responseWaiting = 0
  for (let i = 0; i < 100; i++) {
    const result = await setup.query(
      "select count(*)::int as waiting from pg_stat_activity where application_name='owner_race_1' and wait_event_type='Lock'",
    )
    responseWaiting = result.rows[0].waiting
    if (responseWaiting === 1) break
    await pause(20)
  }
  await setup.query('commit')
  const responseOutcome = await respondWhileLocked
  if (
    readWhileLocked !== 'read' ||
    responseWaiting !== 1 ||
    responseOutcome !== 'responded'
  )
    throw new Error(
      `Seller read locking regressed: ${JSON.stringify({ readWhileLocked, responseWaiting, responseOutcome })}`,
    )
  console.log(
    'PASS: a seller read completes while staff hold the tenant lock; the seller response waits for it.',
  )
} finally {
  await Promise.allSettled(clients.map((c) => c.end()))
  await admin.query(`drop database if exists "${database}"`)
  await admin.end()
}
