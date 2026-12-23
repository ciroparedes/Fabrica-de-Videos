'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const assetTaxonomy = require('../packages/core/asset-taxonomy.cjs');
test('Asset buckets distinguish vector, raster and video',()=>{
  assert.deepEqual(assetTaxonomy.VISUAL_ASSET_BUCKETS, ['png-front', 'png-back', 'brands', 'captures']);
  assert.equal(assetTaxonomy.PLACEMENT_TO_DIR.brands, 'brands');
  assert.equal(assetTaxonomy.DIR_TO_PLACEMENT.brands, 'brands');
  assert.equal(assetTaxonomy.classifyAssetRelPath('assets/brands/openai.svg'), 'brand-svg');
  assert.equal(assetTaxonomy.classifyAssetRelPath('assets/brands/badge.png'), 'brand-raster');
  assert.equal(assetTaxonomy.classifyAssetRelPath('assets/videos/ciro-cutout.webm'), 'video');
});
