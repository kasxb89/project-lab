// Read only the two public source files; no runtime API, environment or credentials.
import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = dirname(fileURLToPath(import.meta.url));
const sourceRoot = resolve(directory, '../../../..');
const catalogFile = 'shared/retail-model-catalog.json';
const contractFile = 'docs/backend/ycapi-web-contract.json';
const outputFile = join(directory, 'model-catalog.json');
// Audit inputs stay in this repository; only model-catalog.json is embedded.
const auditDirectory = join(directory, 'source-snapshots');
const auditFiles = ['ycapi-catalog.json', 'ycapi-web-contract.json'].map(file => join(auditDirectory, file));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const reject = () => { throw new Error('YCAPI_PUBLIC_CATALOG_CONTRACT_MISMATCH'); };
const canonical = value => {
  if (Array.isArray(value)) return value.map(canonical);
  if (!object(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
};

export function buildCatalogSnapshot(catalogBytes, contractBytes, priceBook) {
  const catalog = JSON.parse(catalogBytes.toString('utf8'));
  const contract = JSON.parse(contractBytes.toString('utf8'));
  if (!object(catalog.metadata) || !Array.isArray(catalog.models) || !catalog.models.length || catalog.models.length>1000 || catalog.metadata.modelCount !== catalog.models.length ||
      !object(contract.catalog) || contract.catalog.count !== catalog.models.length || contract.catalog.publicIdPrefix !== 'ycapi-' || contract.catalog.sourceFile !== catalogFile || !Array.isArray(contract.catalog.models) || contract.catalog.models.length !== catalog.models.length ||
      catalog.metadata.source !== 'https://ycapi.token6688.com/v1/logical-models' || contract.catalog.source !== catalog.metadata.source ||
      !object(contract.implementation) || !object(contract.pricing) || contract.pricing.currency !== 'CNY' || contract.pricing.markupPerImage !== 0.1 || contract.pricing.markupPerOutputSecond !== 0.1 ||
      !object(contract.checks) || !Array.isArray(catalog.metadata.knownIssues) || !Array.isArray(contract.checks.knownIssues)) reject();

  const nodeRoutes = {
    models: 'GET /api/models', quote: 'POST /api/creative/quote',
    submit: 'POST /api/creative/jobs', query: 'GET /api/creative/jobs/:id',
  };
  if (contract.implementation.pricingAuthority !== 'Node server; Go/admin mirror only; do not add the markup twice' ||
      !object(contract.implementation.routes) || Object.keys(contract.implementation.routes).length !== Object.keys(nodeRoutes).length ||
      Object.entries(nodeRoutes).some(([key, value]) => contract.implementation.routes[key] !== value) ||
      !Array.isArray(contract.implementation.submitRequires) || !contract.implementation.submitRequires.length || contract.implementation.submitRequires.some(value => typeof value !== 'string' || !value.trim()) ||
      !['ycapi-cost-plus-v1','ycapi-retail-20261030-v1'].includes(contract.pricing.version) || contract.pricing.precision !== 6 ||
      ['image', 'video', 'nativeCreditConversion', 'tokenMetered', 'h3Composition'].some(key => typeof contract.pricing[key] !== 'string' || !contract.pricing[key].trim()) ||
      !Number.isInteger(catalog.metadata.version) || !Number.isInteger(contract.version) || !/^[a-f0-9]{64}$/.test(catalog.metadata.sha256 || '') ||
      !Number.isFinite(Date.parse(catalog.metadata.checkedAt)) || !Number.isFinite(Date.parse(contract.updatedAt))) reject();

  const counterparts = new Map(contract.catalog.models.map(model => [model.upstreamModelId, model]));
  if (counterparts.size !== catalog.models.length) reject();
  const seen = new Set();
  const models = catalog.models.map(model => {
    const counterpart = counterparts.get(model.id);
    if (!object(model) || typeof model.id !== 'string' || !/^[A-Za-z0-9._-]{1,200}$/.test(model.id) || seen.has(model.id) ||
        !counterpart || counterpart.id !== `ycapi-${model.id}` || counterpart.kind !== model.type || typeof counterpart.name !== 'string' || !counterpart.name.trim() ||
        counterpart.billingMode !== model.billing_mode || counterpart.billingUnit !== model.billing_unit || !['image', 'video','text','audio'].includes(model.type) ||
        !object(model.param_schema) || !Object.keys(model.param_schema).length || !Array.isArray(model.capabilities) || !Array.isArray(model.tags) ||
        (model.linkages !== undefined && !Array.isArray(model.linkages))) reject();
    seen.add(model.id);
    const result = { id: counterpart.id, upstreamModelId: model.id, name: counterpart.name, kind: model.type, paramSchema: model.param_schema, linkages: model.linkages ?? [] };
    const fields = {
      upstreamPublicId: 'public_id', catalogName: 'display_name', nameEn: 'display_name_en', nameZh: 'display_name_zh', provider: 'provider',
      description: 'description', descriptionEn: 'description_en', descriptionZh: 'description_zh', inputHintZh: 'input_hint_zh',
      catalogBillingMode: 'billing_mode', catalogBillingUnit: 'billing_unit', iconKey: 'icon_key', tags: 'tags', capabilities: 'capabilities',
      maxPromptChars: 'max_prompt_chars', frameReferenceExclusive: 'frame_reference_exclusive',
    };
    for (const [destination, source] of Object.entries(fields)) if (model[source] !== undefined) result[destination] = model[source];
    if(model.retail_offers)result.retailOffers=model.retail_offers;
    if(priceBook)result.priceRows=priceBook.rows.filter(row=>row.modelId===model.id).map(row=>({...row,params:Object.fromEntries(Object.entries(row.params||{}).filter(([key])=>!['prompt','input','messages'].includes(key)))}));
    return result;
  }).sort((left, right) => left.id < right.id ? -1 : Number(left.id > right.id));

  return {
    schema: 1, count: models.length,
    source: {
      catalog: { file: catalogFile, sha256: digest(catalogBytes), version: catalog.metadata.version, checkedAt: catalog.metadata.checkedAt, upstreamSha256: catalog.metadata.sha256, url: catalog.metadata.source },
      contract: { file: contractFile, sha256: digest(contractBytes), version: contract.version, updatedAt: contract.updatedAt },
    },
    execution: {
      owner: 'node', gatewayAvailability: 'not-implied-by-catalog', quoteAvailableHere: false, submitAvailableHere: false,
      nodeRoutes: contract.implementation.routes, submitRequires: contract.implementation.submitRequires,
      ...(contract.mjBlendTransport === undefined ? {} : { mjBlendTransport: contract.mjBlendTransport }),
    },
    pricing: { ...contract.pricing, authority: 'node', applyMarkupHere: false },
    verification: {
      scope: 'snapshot-free-validation-only', generationCallsThisSync: 0, paidGenerationAllModelsVerified: false, currentAccountAvailability: 'unknown',
      generationVerification: catalog.metadata.generationVerification,
      ...(catalog.metadata.integrationChecks === undefined ? {} : { catalogIntegrationChecks: catalog.metadata.integrationChecks }),
      sourceChecks: contract.checks,
      knownIssues: [
        ...catalog.metadata.knownIssues.map(issue => ({ ...issue, evidenceSource: 'catalog' })),
        ...contract.checks.knownIssues.map(issue => ({ ...issue, evidenceSource: 'contract' })),
      ],
    },
    models,
  };
}

export async function syncCatalog({ check = false } = {}) {
  const sources = await Promise.allSettled([readFile(join(sourceRoot, catalogFile)), readFile(join(sourceRoot, contractFile))]);
  let inputBytes, sourceMode;
  if (sources.every(source => source.status === 'fulfilled')) {
    inputBytes = sources.map(source => source.value);
    sourceMode = 'shared-source';
  } else if (check && sources.every(source => source.status === 'rejected' && source.reason.code === 'ENOENT')) {
    inputBytes = await Promise.all(auditFiles.map(file => readFile(file)));
    sourceMode = 'bundled-audit';
  } else {
    throw new Error('YCAPI_PUBLIC_SOURCE_INPUTS_INCOMPLETE_OR_UNAVAILABLE');
  }
  const [catalogBytes, contractBytes] = inputBytes;
  const priceBookBytes=await readFile(sourceMode==='bundled-audit'?join(auditDirectory,'retail-price-book.json'):join(sourceRoot,'server/retail-price-book.json'));
  const built=buildCatalogSnapshot(catalogBytes,contractBytes,JSON.parse(priceBookBytes));
  const snapshot = Buffer.from(JSON.stringify(canonical(built), null, 2) + '\n');
  const outputs = [{file:join(auditDirectory,'retail-price-book.json'),bytes:priceBookBytes},{ file: outputFile, bytes: snapshot }, ...auditFiles.map((file, index) => ({ file, bytes: inputBytes[index] }))];
  const changed = [];
  for (const output of outputs) {
    let current;
    try { current = await readFile(output.file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (!current?.equals(output.bytes)) changed.push(output);
  }
  if (changed.length && check) throw new Error('YCAPI_CATALOG_SNAPSHOT_OUT_OF_SYNC');
  if (changed.length) {
    await mkdir(auditDirectory, { recursive: true });
    for (const output of changed) await writeFile(output.file, output.bytes);
  }
  return { changed: changed.length > 0, sha256: digest(snapshot), count: built.count, sourceMode };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === await realpath(process.argv[1]).catch(() => undefined)) {
  try {
    if (process.argv.slice(2).some(argument => argument !== '--check')) throw new Error('USAGE: node yunshu/catalog/sync-catalog.mjs [--check]');
    process.stdout.write(JSON.stringify(await syncCatalog({ check: process.argv.includes('--check') })) + '\n');
  } catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 1; }
}
