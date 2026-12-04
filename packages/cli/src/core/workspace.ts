import { Bango } from '@lbdudc/bango';
import { configureWorkspace } from '@lbdudc/linea-core/workspace';
import type { MetamodelEngine } from '@lbdudc/linea-core';
import { packageSourceOf } from './git.js';

/**
 * The workspace (lines, products, modules and metamodels as folders) is linea-core's. What it is given here: bango as its metamodel
 * engine, and the git host's packages behind the folders' own, so a local line can use `gitlab:…` modules.
 */
configureWorkspace({ createEngine: () => new Bango() as unknown as MetamodelEngine, sourceOf: (folders, workdir) => packageSourceOf(folders, workdir) });

export * from '@lbdudc/linea-core/workspace';
