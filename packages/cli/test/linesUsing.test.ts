import { describe, it, expect } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { linesUsing } from '../src/core/gitops.js';
import { selectedFeatures } from '../src/core/selection.js';
import { useTmpDirs } from './helpers.js';

const tmpDir = useTmpDirs('linea-cli-linesusing');

const write = (file: string, content: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
};

describe('linesUsing', () => {
  it('finds the lines that name a copy of the host by its place there, and a package of the workspace by its folder', () => {
    const ws = tmpDir();
    const copy = path.join(ws, 'modules', 'main-component');
    write(path.join(copy, 'module.json'), { name: 'main-component', version: '0.4.5' });
    write(path.join(copy, '.linea', 'origin.json'), { provider: 'gitlab', webUrl: 'https://gitlab.example/linea/modules/main-component' });
    write(path.join(ws, 'modular', 'spl.json'), { modules: { 'gitlab:linea/modules/main-component': '^0.4.0' } });
    write(path.join(ws, 'other', 'spl.json'), { modules: { 'file:modules/main-component': '*' } });
    write(path.join(ws, 'proyecto', 'spl.json'), { metamodels: { 'file:metamodels/basic': '*' } });
    const pkg = { kind: 'module' as const, location: 'file:modules/main-component', dir: copy };
    expect(linesUsing(ws, pkg).sort()).toEqual(['modular', 'other']);
    expect(linesUsing(ws, { kind: 'metamodel', location: 'file:metamodels/basic', dir: path.join(ws, 'metamodels', 'basic') })).toEqual(['proyecto']);
  });
});

describe('selectedFeatures', () => {
  it('takes the features of the spec and those of the selection model', () => {
    const dir = tmpDir();
    write(path.join(dir, '.linea', 'models', 'featureselection.featureselection'), 'model Root\nselect Map\nselect Table\n');
    expect(selectedFeatures(dir, { features: ['Root', 'Map'] })).toEqual(['Root', 'Map', 'Table']);
    expect(selectedFeatures(tmpDir(), { features: ['A'] })).toEqual(['A']);
  });
});
