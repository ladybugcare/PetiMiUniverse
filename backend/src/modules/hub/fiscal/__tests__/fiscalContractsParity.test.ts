import * as fs from 'fs';
import * as path from 'path';
import {
  ALL_HUB_FISCAL_PERMISSIONS,
  FISCAL_NON_WILDCARD_PERMISSIONS,
} from '../contracts/permissions';
import { hasPermission as backendHasPermission } from '../../../../utils/permissions';

describe('fiscal contracts parity', () => {
  const pkgDir = path.resolve(__dirname, '../../../../../../packages/fiscal-contracts/src');
  const backendDir = path.resolve(__dirname, '../contracts');

  it('mantém paridade byte-a-byte entre packages/fiscal-contracts/src e backend/src/modules/hub/fiscal/contracts', () => {
    const pkgFiles = fs
      .readdirSync(pkgDir)
      .filter((f) => f.endsWith('.ts'))
      .sort();
    const backendFiles = fs
      .readdirSync(backendDir)
      .filter((f) => f.endsWith('.ts'))
      .sort();

    expect(backendFiles).toEqual(pkgFiles);
    expect(pkgFiles.length).toBeGreaterThanOrEqual(7);

    for (const file of pkgFiles) {
      const pkgContent = fs.readFileSync(path.join(pkgDir, file), 'utf8');
      const backendContent = fs.readFileSync(path.join(backendDir, file), 'utf8');
      expect(backendContent).toBe(pkgContent);
    }
  });

  it('mantém paridade de hub.fiscal.* e NON_WILDCARD_PERMISSIONS entre backend e packages/web-core', () => {
    const webCorePath = path.resolve(
      __dirname,
      '../../../../../../packages/web-core/src/permissions.ts',
    );
    const webCoreSrc = fs.readFileSync(webCorePath, 'utf8');

    for (const perm of ALL_HUB_FISCAL_PERMISSIONS) {
      if (FISCAL_NON_WILDCARD_PERMISSIONS.includes(perm)) {
        expect(webCoreSrc).toContain(`'${perm}'`);
        expect(backendHasPermission('CADMIN', perm)).toBe(false);
      } else {
        expect(webCoreSrc).toContain(`'${perm}'`);
        expect(backendHasPermission('CADMIN', perm)).toBe(true);
      }
    }
    expect(webCoreSrc).toContain('NON_WILDCARD_PERMISSIONS');
  });
});
