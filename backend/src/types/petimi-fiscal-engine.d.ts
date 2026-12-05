/**
 * Declarações mínimas para o motor fiscal ESM (DEV-FISCAL-001).
 * A implementação vive em `packages/fiscal-engine` (import dinâmico em runtime).
 */

declare module '@petimi/fiscal-engine/nfse' {
  export type NfseHomologSimIssueInput = {
    cnpj: string;
    im?: string;
    xNome: string;
    cMun: string;
    xMun?: string;
    uf?: 'SP';
    cep?: string;
    cTribNac: string;
    xDescServ: string;
    vServ: string;
    serie?: string;
    nDPS?: string;
    tomador: {
      cpf?: string;
      cnpj?: string;
      xNome: string;
    };
    opSimpNac?: '1' | '2' | '3';
    regApTribSN?: '1' | '2' | '3';
    incluirIbsCbs?: boolean;
    clockIso?: string;
  };

  export type NfseHomologSimIssueResult = {
    mode: 'sim';
    environment: 'homologation';
    tpAmb: 2;
    persistence: 'ephemeral_no_fiscal_tables';
    idDps45: string;
    idConsulta42: string;
    accessKey: string;
    nNfse: string | null;
    dpsXmlByteLength: number;
    nfseXmlByteLength: number;
    nfseXml: string;
    schemaValidated20261124: true;
    accountingPlaceholders: true;
    gate0Status: 'closed';
  };

  export function issueNfseHomologationSim(
    input: NfseHomologSimIssueInput,
  ): Promise<NfseHomologSimIssueResult>;
}
