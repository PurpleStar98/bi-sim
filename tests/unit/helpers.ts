import fs from 'node:fs';
import path from 'node:path';
import { Dataset } from '../../src/data/dataset';

let ds: Dataset | null = null;
const dir = path.resolve(__dirname, '../../public/data');
const read = (f: string) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));

/** Echter Bielefeld-Datensatz aus public/data */
export function realDataset(): Dataset {
  if (!ds) ds = new Dataset(read('meta.json'), read('network.json'), read('streets.json'), read('intersections.json'), read('districts.geojson'));
  return ds;
}

/** Deterministischer Zufallsgenerator */
export function seeded(seed = 1) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}
