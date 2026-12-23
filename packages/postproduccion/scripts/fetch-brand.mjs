import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {searchCommonsMedia} from './commons-search.mjs';
import {fetchPublicImage, sanitizeSvgFile} from './fetch-image.mjs';
import {inspectBrandAsset} from './brand-transparency.mjs';

export const BRAND_CATALOG = {
  // AI, Models & Developer Platforms
  openai: {
    simpleSlug: 'openai',
    lobeSlug: 'openai',
    colorCommonsQuery: 'intitle:"OpenAI logo 2025 (wordmark).svg"',
    iconCommonsQuery: 'intitle:"OpenAI logo 2025 (symbol).svg"',
    wordmarkCommonsQuery: 'intitle:"OpenAI logo 2025 (wordmark).svg"',
  },
  chatgpt: {
    simpleSlug: 'openai',
    lobeSlug: 'openai',
    colorCommonsQuery: 'intitle:"ChatGPT logo.svg"',
    iconCommonsQuery: 'intitle:"ChatGPT logo.svg"',
    wordmarkCommonsQuery: 'intitle:"OpenAI logo 2025 (wordmark).svg"',
  },
  codex: {
    simpleSlug: 'openai',
    lobeSlug: 'openai',
    colorCommonsQuery: 'intitle:"ChatGPT logo.svg"',
    iconCommonsQuery: 'intitle:"ChatGPT logo.svg"',
    wordmarkCommonsQuery: 'intitle:"OpenAI logo 2025 (wordmark).svg"',
  },
  anthropic: {
    simpleSlug: 'anthropic',
    lobeSlug: 'anthropic',
    colorCommonsQuery: 'intitle:"Anthropic logo.svg"',
    iconCommonsQuery: 'Anthropic symbol',
    wordmarkCommonsQuery: 'intitle:"Anthropic logo.svg"',
  },
  claude: {
    simpleSlug: 'claude',
    lobeSlug: 'claude',
    colorCommonsQuery: 'Claude AI logo',
    iconCommonsQuery: 'Claude AI symbol',
    wordmarkCommonsQuery: 'Claude AI logo',
  },
  'claude-code': {
    simpleSlug: 'claude',
    lobeSlug: 'claude',
    colorCommonsQuery: 'Claude AI logo',
    iconCommonsQuery: 'Claude AI symbol',
    wordmarkCommonsQuery: 'Claude AI logo',
  },
  gemini: {
    simpleSlug: 'googlegemini',
    lobeSlug: 'gemini',
    colorCommonsQuery: 'intitle:"Google Gemini logo.svg"',
    iconCommonsQuery: 'Google Gemini icon',
    wordmarkCommonsQuery: 'intitle:"Google Gemini logo.svg"',
  },
  googlegemini: {
    simpleSlug: 'googlegemini',
    lobeSlug: 'gemini',
    colorCommonsQuery: 'intitle:"Google Gemini logo.svg"',
    iconCommonsQuery: 'Google Gemini icon',
    wordmarkCommonsQuery: 'intitle:"Google Gemini logo.svg"',
  },
  google: {
    simpleSlug: 'google',
    lobeSlug: 'google',
    colorCommonsQuery: 'intitle:"Google G Logo.svg"',
    iconCommonsQuery: 'intitle:"Google G Logo.svg"',
    wordmarkCommonsQuery: 'intitle:"Google 2015 logo.svg"',
  },
  antigravity: {
    simpleSlug: 'google',
    lobeSlug: 'google',
    colorCommonsQuery: 'intitle:"Google G Logo.svg"',
    iconCommonsQuery: 'intitle:"Google G Logo.svg"',
    wordmarkCommonsQuery: 'intitle:"Google 2015 logo.svg"',
  },
  deepseek: {
    simpleSlug: null,
    lobeSlug: 'deepseek',
    colorCommonsQuery: 'intitle:"DeepSeek logo.svg"',
    iconCommonsQuery: 'DeepSeek icon',
    wordmarkCommonsQuery: 'intitle:"DeepSeek logo.svg"',
  },
  qwen: {
    simpleSlug: 'alibabacloud',
    lobeSlug: 'qwen',
    colorCommonsQuery: 'Qwen logo',
    iconCommonsQuery: 'Qwen logo',
    wordmarkCommonsQuery: 'Qwen logo',
  },
  mistral: {
    simpleSlug: 'mistralai',
    lobeSlug: 'mistral',
    colorCommonsQuery: 'intitle:"Mistral AI logo"',
    iconCommonsQuery: 'Mistral AI logo',
    wordmarkCommonsQuery: 'Mistral AI logo',
  },
  xai: {
    simpleSlug: 'x',
    lobeSlug: 'xai',
    colorCommonsQuery: 'xAI logo',
    iconCommonsQuery: 'xAI logo',
    wordmarkCommonsQuery: 'xAI logo',
  },
  grok: {
    simpleSlug: null,
    lobeSlug: 'grok',
    colorCommonsQuery: 'Grok logo',
    iconCommonsQuery: 'Grok logo',
    wordmarkCommonsQuery: 'Grok logo',
  },
  perplexity: {
    simpleSlug: 'perplexity',
    lobeSlug: 'perplexity',
    colorCommonsQuery: 'Perplexity AI logo',
    iconCommonsQuery: 'Perplexity AI logo',
    wordmarkCommonsQuery: 'Perplexity AI logo',
  },
  huggingface: {
    simpleSlug: 'huggingface',
    lobeSlug: 'huggingface',
    colorCommonsQuery: 'intitle:"Hugging Face logo"',
    iconCommonsQuery: 'Hugging Face logo',
    wordmarkCommonsQuery: 'Hugging Face logo',
  },
  llama: {
    simpleSlug: 'meta',
    lobeSlug: 'meta',
    colorCommonsQuery: 'intitle:"Meta Platforms Inc. logo.svg"',
    iconCommonsQuery: 'intitle:"Meta Platforms Inc. logo.svg"',
    wordmarkCommonsQuery: 'intitle:"Meta Platforms Inc. logo.svg"',
  },
  cursor: {
    simpleSlug: null,
    lobeSlug: 'cursor',
    colorCommonsQuery: 'Cursor editor logo',
    iconCommonsQuery: 'Cursor editor logo',
    wordmarkCommonsQuery: 'Cursor editor logo',
  },
  midjourney: {
    simpleSlug: null,
    lobeSlug: 'midjourney',
    colorCommonsQuery: 'Midjourney Emblem',
    iconCommonsQuery: 'Midjourney Emblem',
    wordmarkCommonsQuery: 'Midjourney Emblem',
  },
  cohere: {
    simpleSlug: null,
    lobeSlug: 'cohere',
    colorCommonsQuery: 'Cohere logo',
    iconCommonsQuery: 'Cohere logo',
    wordmarkCommonsQuery: 'Cohere logo',
  },

  // Semiconductors & Hardware
  nvidia: {
    simpleSlug: 'nvidia',
    lobeSlug: 'nvidia',
    colorCommonsQuery: 'intitle:"Nvidia logo.svg"',
    iconCommonsQuery: 'intitle:"Nvidia logo.svg"',
    wordmarkCommonsQuery: 'intitle:"Nvidia logo.svg"',
  },
  tsmc: {
    simpleSlug: null,
    lobeSlug: null,
    colorCommonsQuery: 'intitle:"TSMC wordmark.svg"',
    iconCommonsQuery: 'intitle:"TSMC wordmark.svg"',
    wordmarkCommonsQuery: 'intitle:"TSMC wordmark.svg"',
  },
  asml: {
    simpleSlug: null,
    lobeSlug: null,
    colorCommonsQuery: 'intitle:"ASML Holding N.V. logo.svg"',
    iconCommonsQuery: 'intitle:"ASML Holding N.V. logo.svg"',
    wordmarkCommonsQuery: 'intitle:"ASML Holding N.V. logo.svg"',
  },
  amd: {
    simpleSlug: 'amd',
    lobeSlug: null,
    vlzSlug: 'amd',
    colorCommonsQuery: 'intitle:"AMD Logo.svg"',
    iconCommonsQuery: 'intitle:"AMD Logo.svg"',
    wordmarkCommonsQuery: 'intitle:"AMD Logo.svg"',
  },
  intel: {
    simpleSlug: 'intel',
    lobeSlug: null,
    vlzSlug: 'intel',
    colorCommonsQuery: 'intitle:"Intel logo (2020, dark blue).svg"',
    iconCommonsQuery: 'intitle:"Intel logo (2020, dark blue).svg"',
    wordmarkCommonsQuery: 'intitle:"Intel logo (2020, dark blue).svg"',
  },
  arm: {
    simpleSlug: 'arm',
    lobeSlug: null,
    colorCommonsQuery: 'intitle:"Arm logo 2017.svg"',
    iconCommonsQuery: 'intitle:"Arm logo 2017.svg"',
    wordmarkCommonsQuery: 'intitle:"Arm logo 2017.svg"',
  },
  qualcomm: {
    simpleSlug: 'qualcomm',
    lobeSlug: null,
    colorCommonsQuery: 'intitle:"Qualcomm-Logo.svg"',
    iconCommonsQuery: 'intitle:"Qualcomm-Logo.svg"',
    wordmarkCommonsQuery: 'intitle:"Qualcomm-Logo.svg"',
  },
  broadcom: {
    simpleSlug: 'broadcom',
    lobeSlug: null,
    colorCommonsQuery: 'intitle:"Broadcom Ltd Logo.svg"',
    iconCommonsQuery: 'intitle:"Broadcom Ltd Logo.svg"',
    wordmarkCommonsQuery: 'intitle:"Broadcom Ltd Logo.svg"',
  },
  micron: {
    simpleSlug: null,
    lobeSlug: null,
    colorCommonsQuery: 'intitle:"Micron Technology logo.svg"',
    iconCommonsQuery: 'intitle:"Micron Technology logo.svg"',
    wordmarkCommonsQuery: 'intitle:"Micron Technology logo.svg"',
  },
  foxconn: {
    simpleSlug: 'foxconn',
    lobeSlug: null,
    colorCommonsQuery: 'intitle:"Foxconn logo.svg"',
    iconCommonsQuery: 'intitle:"Foxconn logo.svg"',
    wordmarkCommonsQuery: 'intitle:"Foxconn logo.svg"',
  },

  // Big Tech, Cloud & Enterprise
  apple: {
    simpleSlug: 'apple',
    lobeSlug: 'apple',
    colorCommonsQuery: 'intitle:"Apple logo black.svg"',
    iconCommonsQuery: 'intitle:"Apple logo black.svg"',
    wordmarkCommonsQuery: 'intitle:"Apple logo black.svg"',
  },
  microsoft: {
    simpleSlug: 'microsoft',
    lobeSlug: 'microsoft',
    colorCommonsQuery: 'intitle:"Microsoft logo.svg"',
    iconCommonsQuery: 'intitle:"Microsoft logo.svg"',
    wordmarkCommonsQuery: 'intitle:"Microsoft logo (2012).svg"',
  },
  meta: {
    simpleSlug: 'meta',
    lobeSlug: 'meta',
    colorCommonsQuery: 'intitle:"Meta Platforms Inc. logo.svg"',
    iconCommonsQuery: 'intitle:"Meta Platforms Inc. logo.svg"',
    wordmarkCommonsQuery: 'intitle:"Meta Platforms Inc. logo.svg"',
  },
  amazon: {
    simpleSlug: 'amazon',
    lobeSlug: null,
    vlzSlug: 'amazon',
    colorCommonsQuery: 'intitle:"Amazon logo.svg"',
    iconCommonsQuery: 'intitle:"Amazon icon.svg"',
    wordmarkCommonsQuery: 'intitle:"Amazon logo.svg"',
  },
  aws: {
    simpleSlug: 'amazonaws',
    lobeSlug: 'aws',
    colorCommonsQuery: 'intitle:"Amazon Web Services Logo.svg"',
    iconCommonsQuery: 'intitle:"Amazon Web Services Logo.svg"',
    wordmarkCommonsQuery: 'intitle:"Amazon Web Services Logo.svg"',
  },
  azure: {
    simpleSlug: 'microsoftazure',
    lobeSlug: 'azure',
    colorCommonsQuery: 'intitle:"Microsoft Azure.svg"',
    iconCommonsQuery: 'intitle:"Microsoft Azure.svg"',
    wordmarkCommonsQuery: 'intitle:"Microsoft Azure Logo.svg"',
  },
  alibaba: {
    simpleSlug: 'alibabacloud',
    lobeSlug: 'alibabacloud',
    colorCommonsQuery: 'Alibaba Cloud logo',
    iconCommonsQuery: 'Alibaba Cloud logo',
    wordmarkCommonsQuery: 'Alibaba Cloud logo',
  },
  github: {
    simpleSlug: 'github',
    lobeSlug: 'github',
    colorCommonsQuery: 'intitle:"Octicons-mark-github.svg"',
    iconCommonsQuery: 'intitle:"Octicons-mark-github.svg"',
    wordmarkCommonsQuery: 'intitle:"GitHub logo 2013.svg"',
  },
  oracle: {
    simpleSlug: 'oracle',
    lobeSlug: null,
    vlzSlug: 'oracle',
    colorCommonsQuery: 'intitle:"Oracle logo.svg"',
    iconCommonsQuery: 'intitle:"Oracle logo.svg"',
    wordmarkCommonsQuery: 'intitle:"Oracle logo.svg"',
  },
  salesforce: {
    simpleSlug: 'salesforce',
    lobeSlug: null,
    vlzSlug: 'salesforce',
    colorCommonsQuery: 'intitle:"Salesforce.com logo.svg"',
    iconCommonsQuery: 'intitle:"Salesforce.com logo.svg"',
    wordmarkCommonsQuery: 'intitle:"Salesforce.com logo.svg"',
  },
  sap: {
    simpleSlug: 'sap',
    lobeSlug: null,
    vlzSlug: 'sap',
    colorCommonsQuery: 'intitle:"SAP 2011 logo.svg"',
    iconCommonsQuery: 'intitle:"SAP 2011 logo.svg"',
    wordmarkCommonsQuery: 'intitle:"SAP 2011 logo.svg"',
  },
  ibm: {
    simpleSlug: 'ibm',
    lobeSlug: null,
    vlzSlug: 'ibm',
    colorCommonsQuery: 'intitle:"IBM logo.svg"',
    iconCommonsQuery: 'intitle:"IBM logo.svg"',
    wordmarkCommonsQuery: 'intitle:"IBM logo.svg"',
  },
  snowflake: {
    simpleSlug: 'snowflake',
    lobeSlug: null,
    vlzSlug: 'snowflake',
    colorCommonsQuery: 'intitle:"Snowflake Logo.svg"',
    iconCommonsQuery: 'intitle:"Snowflake Logo.svg"',
    wordmarkCommonsQuery: 'intitle:"Snowflake Logo.svg"',
  },
  databricks: {
    simpleSlug: 'databricks',
    lobeSlug: null,
    vlzSlug: 'databricks',
    colorCommonsQuery: 'Databricks Logo',
    iconCommonsQuery: 'Databricks Logo',
    wordmarkCommonsQuery: 'Databricks Logo',
  },
  palantir: {
    simpleSlug: 'palantir',
    lobeSlug: null,
    colorCommonsQuery: 'Palantir Technologies logo',
    iconCommonsQuery: 'Palantir Technologies logo',
    wordmarkCommonsQuery: 'Palantir Technologies logo',
  },
  cloudflare: {
    simpleSlug: 'cloudflare',
    lobeSlug: 'cloudflare',
    colorCommonsQuery: 'intitle:"Cloudflare Logo.svg"',
    iconCommonsQuery: 'intitle:"Cloudflare Logo.svg"',
    wordmarkCommonsQuery: 'intitle:"Cloudflare Logo.svg"',
  },
  vercel: {
    simpleSlug: 'vercel',
    lobeSlug: 'vercel',
    colorCommonsQuery: 'Vercel logo',
    iconCommonsQuery: 'Vercel logo',
    wordmarkCommonsQuery: 'Vercel logo',
  },

  // Mobility, Aerospace & Consumer
  tesla: {
    simpleSlug: 'tesla',
    lobeSlug: null,
    vlzSlug: 'tesla',
    colorCommonsQuery: 'intitle:"Tesla Motors.svg"',
    iconCommonsQuery: 'intitle:"Tesla T symbol.svg"',
    wordmarkCommonsQuery: 'intitle:"Tesla Motors.svg"',
  },
  byd: {
    simpleSlug: null,
    lobeSlug: null,
    colorCommonsQuery: 'intitle:"BYD Auto 2022 logo.svg"',
    iconCommonsQuery: 'intitle:"BYD Auto Logo.svg"',
    wordmarkCommonsQuery: 'intitle:"BYD Auto 2022 logo.svg"',
  },
  spacex: {
    simpleSlug: 'spacex',
    lobeSlug: null,
    colorCommonsQuery: 'intitle:"SpaceX-Logo.svg"',
    iconCommonsQuery: 'intitle:"SpaceX-Logo.svg"',
    wordmarkCommonsQuery: 'intitle:"SpaceX-Logo.svg"',
  },
  uber: {
    simpleSlug: 'uber',
    lobeSlug: null,
    colorCommonsQuery: 'intitle:"Uber logo 2018.svg"',
    iconCommonsQuery: 'intitle:"Uber logo 2018.svg"',
    wordmarkCommonsQuery: 'intitle:"Uber logo 2018.svg"',
  },
  airbnb: {
    simpleSlug: 'airbnb',
    lobeSlug: null,
    vlzSlug: 'airbnb',
    colorCommonsQuery: 'intitle:"Airbnb Logo Bélo.svg"',
    iconCommonsQuery: 'intitle:"Airbnb Logo Bélo.svg"',
    wordmarkCommonsQuery: 'intitle:"Airbnb Logo Bélo.svg"',
  },
  netflix: {
    simpleSlug: 'netflix',
    lobeSlug: null,
    vlzSlug: 'netflix',
    colorCommonsQuery: 'intitle:"Netflix 2015 logo.svg"',
    iconCommonsQuery: 'intitle:"Netflix 2015 N logo.svg"',
    wordmarkCommonsQuery: 'intitle:"Netflix 2015 logo.svg"',
  },
  spotify: {
    simpleSlug: 'spotify',
    lobeSlug: null,
    vlzSlug: 'spotify',
    colorCommonsQuery: 'intitle:"Spotify logo without text.svg"',
    iconCommonsQuery: 'intitle:"Spotify logo without text.svg"',
    wordmarkCommonsQuery: 'intitle:"Spotify logo with text.svg"',
  },
  tiktok: {
    simpleSlug: 'tiktok',
    lobeSlug: null,
    vlzSlug: 'tiktok',
    colorCommonsQuery: 'TikTok logo',
    iconCommonsQuery: 'TikTok icon',
    wordmarkCommonsQuery: 'TikTok logo',
  },
  bytedance: {
    simpleSlug: 'bytedance',
    lobeSlug: 'bytedance',
    colorCommonsQuery: 'intitle:"ByteDance logo English.svg"',
    iconCommonsQuery: 'ByteDance logo',
    wordmarkCommonsQuery: 'intitle:"ByteDance logo English.svg"',
  },
  youtube: {
    simpleSlug: 'youtube',
    lobeSlug: null,
    vlzSlug: 'youtube',
    colorCommonsQuery: 'intitle:"YouTube full-color icon (2017).svg"',
    iconCommonsQuery: 'intitle:"YouTube full-color icon (2017).svg"',
    wordmarkCommonsQuery: 'intitle:"Logo of YouTube (2015-2017).svg"',
  },
  samsung: {
    simpleSlug: 'samsung',
    lobeSlug: null,
    vlzSlug: 'samsung',
    colorCommonsQuery: 'intitle:"Samsung Logo.svg"',
    iconCommonsQuery: 'intitle:"Samsung Logo.svg"',
    wordmarkCommonsQuery: 'intitle:"Samsung Logo.svg"',
  },
  sony: {
    simpleSlug: 'sony',
    lobeSlug: null,
    colorCommonsQuery: 'intitle:"Sony logo.svg"',
    iconCommonsQuery: 'intitle:"Sony logo.svg"',
    wordmarkCommonsQuery: 'intitle:"Sony logo.svg"',
  },
  huawei: {
    simpleSlug: 'huawei',
    lobeSlug: 'huawei',
    vlzSlug: 'huawei',
    colorCommonsQuery: 'Huawei logo',
    iconCommonsQuery: 'Huawei logo',
    wordmarkCommonsQuery: 'Huawei logo',
  },
  xiaomi: {
    simpleSlug: 'xiaomi',
    lobeSlug: null,
    colorCommonsQuery: 'intitle:"Xiaomi logo (2021-).svg"',
    iconCommonsQuery: 'intitle:"Xiaomi logo (2021-).svg"',
    wordmarkCommonsQuery: 'intitle:"Xiaomi logo (2021-).svg"',
  },
  walmart: {
    simpleSlug: 'walmart',
    lobeSlug: null,
    vlzSlug: 'walmart',
    colorCommonsQuery: 'intitle:"Walmart logo.svg"',
    iconCommonsQuery: 'intitle:"Walmart Spark.svg"',
    wordmarkCommonsQuery: 'intitle:"Walmart logo.svg"',
  },
  disney: {
    simpleSlug: null,
    lobeSlug: null,
    vlzSlug: 'disney',
    colorCommonsQuery: 'intitle:"Disney wordmark.svg"',
    iconCommonsQuery: 'intitle:"Disney wordmark.svg"',
    wordmarkCommonsQuery: 'intitle:"Disney wordmark.svg"',
  },

  // Finance & Global Payments
  blackrock: {
    simpleSlug: null,
    lobeSlug: null,
    colorCommonsQuery: 'intitle:"BlackRock wordmark.svg"',
    iconCommonsQuery: 'intitle:"BlackRock wordmark.svg"',
    wordmarkCommonsQuery: 'intitle:"BlackRock wordmark.svg"',
  },
  jpmorgan: {
    simpleSlug: null,
    lobeSlug: null,
    colorCommonsQuery: 'intitle:"Logo of JPMorganChase 2024.svg"',
    iconCommonsQuery: 'intitle:"JPMorgan logo.svg"',
    wordmarkCommonsQuery: 'intitle:"Logo of JPMorganChase 2024.svg"',
  },
  goldman: {
    simpleSlug: 'goldmansachs',
    lobeSlug: null,
    colorCommonsQuery: 'intitle:"Goldman Sachs.svg"',
    iconCommonsQuery: 'intitle:"Goldman Sachs.svg"',
    wordmarkCommonsQuery: 'intitle:"Goldman Sachs.svg"',
  },
  'goldman-sachs': {
    simpleSlug: 'goldmansachs',
    lobeSlug: null,
    colorCommonsQuery: 'intitle:"Goldman Sachs.svg"',
    iconCommonsQuery: 'intitle:"Goldman Sachs.svg"',
    wordmarkCommonsQuery: 'intitle:"Goldman Sachs.svg"',
  },
  visa: {
    simpleSlug: 'visa',
    lobeSlug: null,
    colorCommonsQuery: 'intitle:"Visa Inc. logo.svg"',
    iconCommonsQuery: 'intitle:"Visa Inc. logo.svg"',
    wordmarkCommonsQuery: 'intitle:"Visa Inc. logo.svg"',
  },
  mastercard: {
    simpleSlug: 'mastercard',
    lobeSlug: null,
    colorCommonsQuery: 'intitle:"Mastercard 2019 logo.svg"',
    iconCommonsQuery: 'intitle:"Mastercard 2019 logo.svg"',
    wordmarkCommonsQuery: 'intitle:"Mastercard 2019 logo.svg"',
  },
  stripe: {
    simpleSlug: 'stripe',
    lobeSlug: null,
    vlzSlug: 'stripe',
    colorCommonsQuery: 'intitle:"Stripe Logo, revised 2016.svg"',
    iconCommonsQuery: 'intitle:"Stripe Logo, revised 2016.svg"',
    wordmarkCommonsQuery: 'intitle:"Stripe Logo, revised 2016.svg"',
  },
  paypal: {
    simpleSlug: 'paypal',
    lobeSlug: null,
    vlzSlug: 'paypal',
    colorCommonsQuery: 'intitle:"PayPal.svg"',
    iconCommonsQuery: 'intitle:"PayPal 2014 logo.svg"',
    wordmarkCommonsQuery: 'intitle:"PayPal.svg"',
  },
  coinbase: {
    simpleSlug: 'coinbase',
    lobeSlug: null,
    vlzSlug: 'coinbase',
    colorCommonsQuery: 'intitle:"Coinbase.svg"',
    iconCommonsQuery: 'intitle:"Coinbase.svg"',
    wordmarkCommonsQuery: 'intitle:"Coinbase.svg"',
  },

  // LatAm & Energy
  mercadolibre: {
    simpleSlug: null,
    lobeSlug: null,
    colorCommonsQuery: 'intitle:"Mercado Libre wordmark (Spanish version).svg"',
    iconCommonsQuery: 'intitle:"Mercado Libre wordmark (Spanish version).svg"',
    wordmarkCommonsQuery: 'intitle:"Mercado Libre wordmark (Spanish version).svg"',
  },
  'mercado-libre': {
    simpleSlug: null,
    lobeSlug: null,
    colorCommonsQuery: 'intitle:"Mercado Libre wordmark (Spanish version).svg"',
    iconCommonsQuery: 'intitle:"Mercado Libre wordmark (Spanish version).svg"',
    wordmarkCommonsQuery: 'intitle:"Mercado Libre wordmark (Spanish version).svg"',
  },
  nubank: {
    simpleSlug: 'nubank',
    lobeSlug: null,
    colorCommonsQuery: 'intitle:"Nubank logo 2021.svg"',
    iconCommonsQuery: 'intitle:"Nubank logo 2021.svg"',
    wordmarkCommonsQuery: 'intitle:"Nubank logo 2021.svg"',
  },
  pemex: {
    simpleSlug: null,
    lobeSlug: null,
    colorCommonsQuery: 'intitle:"Logo Petróleos Mexicanos.svg"',
    iconCommonsQuery: 'intitle:"Logo Petróleos Mexicanos.svg"',
    wordmarkCommonsQuery: 'intitle:"Logo Petróleos Mexicanos.svg"',
  },
  petrobras: {
    simpleSlug: null,
    lobeSlug: null,
    colorCommonsQuery: 'intitle:"Petrobras horizontal logo.svg"',
    iconCommonsQuery: 'intitle:"Petrobras horizontal logo.svg"',
    wordmarkCommonsQuery: 'intitle:"Petrobras horizontal logo.svg"',
  },
  globant: {
    simpleSlug: null,
    lobeSlug: null,
    colorCommonsQuery: 'intitle:"Globant Logo.svg"',
    iconCommonsQuery: 'intitle:"Globant Logo.svg"',
    wordmarkCommonsQuery: 'intitle:"Globant Logo.svg"',
  },
};

const HEADERS = {
  'User-Agent': 'FabricaDeVideos/1.0 (https://localhost; local-editorial-engine)',
  Accept: 'image/svg+xml,text/plain,*/*;q=0.8',
};

function buildDirectCandidates(entry, mode) {
  const candidates = [];
  if (mode === 'color') {
    if (entry.lobeSlug) {
      const slug = encodeURIComponent(entry.lobeSlug);
      candidates.push({
        url: `https://unpkg.com/@lobehub/icons-static-svg@latest/icons/${slug}-color.svg`,
        provider: 'lobehub-icons',
      });
      candidates.push({
        url: `https://unpkg.com/@lobehub/icons-static-svg@latest/icons/${slug}-brand-color.svg`,
        provider: 'lobehub-icons',
      });
    }
    if (entry.vlzSlug) {
      const slug = encodeURIComponent(entry.vlzSlug);
      candidates.push({
        url: `https://www.vectorlogo.zone/logos/${slug}/${slug}-ar21.svg`,
        provider: 'vectorlogo-zone',
      });
      candidates.push({
        url: `https://www.vectorlogo.zone/logos/${slug}/${slug}-icon.svg`,
        provider: 'vectorlogo-zone',
      });
    }
  } else if (mode === 'icon') {
    if (entry.vlzSlug) {
      const slug = encodeURIComponent(entry.vlzSlug);
      candidates.push({
        url: `https://www.vectorlogo.zone/logos/${slug}/${slug}-icon.svg`,
        provider: 'vectorlogo-zone',
      });
    }
    if (entry.simpleSlug) {
      const slug = encodeURIComponent(entry.simpleSlug);
      candidates.push({
        url: `https://cdn.simpleicons.org/${slug}`,
        provider: 'simple-icons',
      });
      candidates.push({
        url: `https://raw.githubusercontent.com/simple-icons/simple-icons/develop/icons/${slug}.svg`,
        provider: 'simple-icons',
      });
      candidates.push({
        url: `https://raw.githubusercontent.com/twbs/icons/main/icons/${slug}.svg`,
        provider: 'bootstrap-icons',
      });
    }
    if (entry.lobeSlug) {
      const slug = encodeURIComponent(entry.lobeSlug);
      candidates.push({
        url: `https://unpkg.com/@lobehub/icons-static-svg@latest/icons/${slug}.svg`,
        provider: 'lobehub-icons',
      });
    }
  } else if (mode === 'wordmark') {
    if (entry.vlzSlug) {
      const slug = encodeURIComponent(entry.vlzSlug);
      candidates.push({
        url: `https://www.vectorlogo.zone/logos/${slug}/${slug}-ar21.svg`,
        provider: 'vectorlogo-zone',
      });
    }
    if (entry.lobeSlug) {
      const slug = encodeURIComponent(entry.lobeSlug);
      candidates.push({
        url: `https://unpkg.com/@lobehub/icons-static-svg@latest/icons/${slug}-brand-color.svg`,
        provider: 'lobehub-icons',
      });
      candidates.push({
        url: `https://unpkg.com/@lobehub/icons-static-svg@latest/icons/${slug}-text.svg`,
        provider: 'lobehub-icons',
      });
      candidates.push({
        url: `https://unpkg.com/@lobehub/icons-static-svg@latest/icons/${slug}-brand.svg`,
        provider: 'lobehub-icons',
      });
    }
  }
  return candidates;
}

export async function fetchBrandSvg({
  brand,
  variant = 'auto',
  outFile,
  color = null,
  verifyTransparency = true,
} = {}) {
  const key = String(brand ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-');
  if (!key) throw new Error('Pass --brand <name-or-slug>.');
  if (!['auto', 'color', 'icon', 'wordmark'].includes(variant)) {
    throw new Error(`Invalid --variant "${variant}". Expected "auto", "color", "icon", or "wordmark".`);
  }
  if (!outFile) throw new Error('Pass --out <file.svg>.');
  const resolvedOut = path.resolve(outFile);
  if (path.extname(resolvedOut).toLowerCase() !== '.svg') {
    throw new Error(`Brand vector output must end in .svg: ${resolvedOut}`);
  }

  const slugClean = key.replace(/[^a-z0-9-]/g, '');
  const entry = BRAND_CATALOG[key] ?? {
    simpleSlug: slugClean.replace(/-/g, ''),
    lobeSlug: slugClean,
    colorCommonsQuery: `${brand} logo`,
    iconCommonsQuery: `${brand} icon logo`,
    wordmarkCommonsQuery: `${brand} logo`,
  };

  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'fetch-brand-'));
  try {
    await mkdir(path.dirname(resolvedOut), {recursive: true});
    const rawSvgPath = path.join(tempDir, 'raw.svg');
    let lastErr = null;

    const finalizeCandidate = async (sourceUrl, provider) => {
      const meta = await sanitizeSvgFile(rawSvgPath, resolvedOut, {
        padViewBoxRatio: 0.045,
        overrideFill: color ? color : null,
      });
      let transparency = null;
      if (verifyTransparency) {
        transparency = await inspectBrandAsset(resolvedOut, {
          id: key,
          representation: 'brand',
          format: 'svg',
        });
        if (transparency && typeof transparency.hasDarkInk === 'boolean') {
          const svgClean = await readFile(resolvedOut, 'utf8');
          if (!/\bdata-has-dark-ink\s*=/.test(svgClean)) {
            const stamped = svgClean.replace(
              /<svg\b/i,
              `<svg data-has-dark-ink="${transparency.hasDarkInk}" data-p10-luma="${transparency.p10Luma}" data-mean-luma="${transparency.meanLuma}" data-p90-luma="${transparency.p90Luma}"`,
            );
            await writeFile(resolvedOut, stamped, 'utf8');
          }
        }
      }
      return {
        ok: true,
        brand: key,
        variant,
        provider,
        sourceUrl,
        file: resolvedOut,
        width: meta.width,
        height: meta.height,
        perimeterTransparent: transparency ? transparency.perimeterTransparent : true,
        ...(transparency
          ? {
              p10Luma: transparency.p10Luma,
              meanLuma: transparency.meanLuma,
              p90Luma: transparency.p90Luma,
              hasDarkInk: transparency.hasDarkInk,
            }
          : {}),
      };
    };

    const tryDirectMode = async mode => {
      for (const item of buildDirectCandidates(entry, mode)) {
        try {
          const response = await fetch(item.url, {headers: HEADERS, redirect: 'follow'});
          if (!response.ok) continue;
          const text = await response.text();
          if (!text.includes('<svg') || text.toLowerCase().includes('<html')) continue;
          await writeFile(rawSvgPath, text, 'utf8');
          return await finalizeCandidate(item.url, item.provider);
        } catch (err) {
          lastErr = err;
        }
      }
      return null;
    };

    const tryCommonsQueries = async queries => {
      const seenQueries = new Set();
      for (const q of queries) {
        if (!q || seenQueries.has(q)) continue;
        seenQueries.add(q);
        try {
          const search = await searchCommonsMedia({
            query: q,
            kind: 'svg',
            limit: 8,
            minWidth: 0,
          });
          for (const candidate of search.items ?? []) {
            try {
              const dl = await fetchPublicImage({url: candidate.url, outFile: rawSvgPath});
              return await finalizeCandidate(dl.sourceUrl ?? candidate.url, 'wikimedia-commons');
            } catch (err) {
              lastErr = err;
            }
          }
        } catch (err) {
          lastErr = err;
        }
      }
      return null;
    };

    if (variant === 'auto' || variant === 'color') {
      const colorDirect = await tryDirectMode('color');
      if (colorDirect) return colorDirect;

      const commonsColor = await tryCommonsQueries([
        entry.colorCommonsQuery,
        entry.wordmarkCommonsQuery,
        entry.iconCommonsQuery,
      ]);
      if (commonsColor) return commonsColor;

      if (variant === 'auto') {
        const monoIcon = await tryDirectMode('icon');
        if (monoIcon) return monoIcon;
        const monoWordmark = await tryDirectMode('wordmark');
        if (monoWordmark) return monoWordmark;
      }
    } else if (variant === 'icon') {
      const iconDirect = await tryDirectMode('icon');
      if (iconDirect) return iconDirect;
      const commonsIcon = await tryCommonsQueries([entry.iconCommonsQuery, entry.colorCommonsQuery]);
      if (commonsIcon) return commonsIcon;
    } else if (variant === 'wordmark') {
      const commonsWordmark = await tryCommonsQueries([
        entry.wordmarkCommonsQuery,
        entry.colorCommonsQuery,
      ]);
      if (commonsWordmark) return commonsWordmark;
      const wordmarkDirect = await tryDirectMode('wordmark');
      if (wordmarkDirect) return wordmarkDirect;
    }

    throw lastErr ?? new Error(`No public SVG brand mark found for "${brand}" (${variant}).`);
  } finally {
    await rm(tempDir, {recursive: true, force: true});
  }
}

export function brandFileSlug(brandName) {
  const raw = String(brandName ?? '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\+/g, '-plus')
    .replace(/#/g, '-sharp')
    .replace(/(^|\s)\./g, '$1dot-')
    .replace(/\./g, '-dot-')
    .replace(/&/g, '-and-');
  return raw.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'brand';
}

export async function fetchBrandsBatch({
  brands,
  outDir,
  variant = 'auto',
  color = null,
  verifyTransparency = true,
  strict = false,
  fetcher = fetchBrandSvg,
} = {}) {
  const list = (Array.isArray(brands) ? brands : String(brands ?? '').split(/[,;|]+/))
    .map(b => String(b ?? '').trim())
    .filter(Boolean);
  if (!list.length) throw new Error('Pass at least one brand in --brands.');
  if (!outDir) throw new Error('Pass --out-dir <folder>.');
  const resolvedOutDir = path.resolve(outDir);
  await mkdir(resolvedOutDir, {recursive: true});

  const seenBrandKeys = new Set();
  const usedSlugs = new Set();
  const items = [];
  const errors = [];

  for (const brandName of list) {
    const normKey = brandName.trim().toLowerCase().replace(/\s+/g, '-');
    if (seenBrandKeys.has(normKey)) continue;
    seenBrandKeys.add(normKey);

    let slug = brandFileSlug(brandName);
    let suffix = 2;
    while (usedSlugs.has(slug)) {
      slug = `${brandFileSlug(brandName)}-${suffix++}`;
    }
    usedSlugs.add(slug);
    const outFile = path.join(resolvedOutDir, `${slug}.svg`);

    try {
      const fetched = await fetcher({
        brand: brandName,
        variant,
        color,
        outFile,
        verifyTransparency,
      });
      items.push(fetched);
    } catch (err) {
      if (strict) throw err;
      errors.push({brand: brandName, slug, error: err?.message ?? String(err)});
    }
  }

  if (items.length === 0 && errors.length > 0) {
    throw new Error(`Failed to fetch all ${errors.length} brand(s): ${errors.map(e => `${e.brand} (${e.error})`).join('; ')}`);
  }

  return {
    ok: errors.length === 0,
    count: items.length,
    failedCount: errors.length,
    outDir: resolvedOutDir,
    items,
    ...(errors.length > 0 ? {errors} : {}),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {values} = parseArgs({
    options: {
      brand: {type: 'string'},
      brands: {type: 'string'},
      variant: {type: 'string', default: 'auto'},
      color: {type: 'string'},
      out: {type: 'string'},
      'out-dir': {type: 'string'},
      strict: {type: 'boolean', default: false},
      'skip-transparency-check': {type: 'boolean', default: false},
    },
  });
  const runner = values.brands
    ? fetchBrandsBatch({
        brands: values.brands,
        outDir: values['out-dir'],
        variant: values.variant,
        color: values.color ?? null,
        verifyTransparency: !values['skip-transparency-check'],
        strict: Boolean(values.strict),
      })
    : fetchBrandSvg({
        brand: values.brand,
        variant: values.variant,
        color: values.color ?? null,
        outFile: values.out,
        verifyTransparency: !values['skip-transparency-check'],
      });
  runner
    .then(res => console.log(JSON.stringify(res, null, 2)))
    .catch(err => {
      console.error(JSON.stringify({error: err.message}));
      process.exitCode = 1;
    });
}
