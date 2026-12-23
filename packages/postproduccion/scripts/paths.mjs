import path from 'node:path';
import config from '../../core/config.cjs';

// Code and persistent assets have independent roots. Explicit fixture roots remain isolated.
export const codeRoot = config.engineRoot;
export const workspaceRoot = config.root;
export const libraryRoot = (projectRoot = workspaceRoot) => path.join(projectRoot, 'library');
export const episodesRoot = (projectRoot = workspaceRoot) => path.resolve(projectRoot) === workspaceRoot
  ? config.episodesRoot : path.join(projectRoot, 'episodes');
