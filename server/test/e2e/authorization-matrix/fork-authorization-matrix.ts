import { readFileSync } from 'fs';
import { join } from 'path';
import { Permission } from '@bookorbit/types';

export function loadForkRoutes<Route>(inventoryDir: string): Route[] {
  return JSON.parse(readFileSync(join(inventoryDir, 'routes.fork.json'), 'utf8')) as Route[];
}

export function loadForkUncoveredRoutes(inventoryDir: string): string[] {
  return JSON.parse(readFileSync(join(inventoryDir, 'uncovered-routes.fork.json'), 'utf8')) as string[];
}

export const forkPermissionProbes = {
  [Permission.AudiobookshelfSync]: { method: 'GET', path: '/audiobookshelf/settings', token: 'allPerms' },
  [Permission.EditionSync]: { method: 'GET', path: '/edition-sync/settings', token: 'allPerms' },
  [Permission.WebSerialAccess]: { method: 'GET', path: '/web-serials/capabilities', token: 'allPerms' },
} as const;
