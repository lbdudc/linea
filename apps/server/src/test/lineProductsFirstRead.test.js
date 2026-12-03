import { test, expect } from 'vitest';
import LineController from '../rest/controllers/lineController.js';

const answerOf = async (controller) => new Promise((resolve, reject) => {
  const res = { status: () => res, send: resolve };
  controller.findLineById({ params: { id: 'l1' }, query: {}, userId: 'u' }, res, reject);
});

const controllerWith = ({ stored, onHost }) => {
  const controller = new LineController();
  let known = stored;
  controller.lineService = {
    findLineById: async () => ({ toObject: () => ({ name: 'line' }) }),
    findMembersByLineId: async () => [],
    deletesLater: () => false,
    findProductsByLineId: async () => known,
  };
  controller.productService = { findEnrolledProducts: async () => { known = onHost; return onHost; } };
  controller.logRepository = { findLastSyncByProductIds: async () => ({}) };
  return controller;
};

const product = { _id: 'p1', lineId: 'l1', spec: { basicData: { name: 'shop', version: '0.0.0' } }, repo: {} };

test('a product nobody has listed yet is on its line at the first read', async () => {
  const line = await answerOf(controllerWith({ stored: [], onHost: [product] }));
  expect(line.products.map((p) => p.name)).toEqual(['shop']);
});

test('a line with no products anywhere stays empty', async () => {
  const line = await answerOf(controllerWith({ stored: [], onHost: [] }));
  expect(line.products).toEqual([]);
});
