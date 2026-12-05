/**
 * @petimi/fiscal-engine — Motor fiscal interno do PetMi Hub (DEV-FISCAL-001 / Fatia 2+4 isolada).
 *
 * - NFS-e Nacional (schema 1.01-20261124 + adapter GET /dps/{id42})
 * - NFC-e 65 SP (rascunhos de homologação; PoC 2 --live ainda BLOCKED)
 * - NF-e 55 apenas validação externa (emissão comercial bloqueada)
 * - Outbox + cofre sintético (Fatia 4 isolada; sem certificados reais)
 *
 * Gate 0 permanece FECHADO. tpAmb=1 bloqueado. experiments/fiscal-poc/ intacta.
 */

export * from './decimal.js';
export * from './security/index.js';
export * from './nfse/index.js';
export * from './nfce/index.js';
export * from './nfe/index.js';
export * from './outbox/index.js';
export * from './vault/index.js';
