export {
  CRYPTO_VERSION_V1,
  generateSyntheticCertificate,
  sealSecretWithEnvelope,
  openSecretEnvelope,
  createSyntheticVaultRecord,
  transitionVaultStatus,
  logicallyDeleteVaultRecord,
  type SyntheticCertificateMaterial,
  type CertificateEnvelopeBlob,
  type CertificateVaultRecord,
} from './syntheticVault.js';

export {
  createInMemoryKekProvider,
  type KekProvider,
  type WrappedDek,
} from './kekProvider.js';
