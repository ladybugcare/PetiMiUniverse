/**
 * Biblioteca de modelos padrão de termos clínicos.
 * Cada clínica importa os que quiser e passa a ter uma cópia editável em Configurações → Termos clínicos.
 *
 * Variáveis `{pet}`, `{tutor}`… seguem `hubClinicalTermTemplates.ts`.
 * Campos que o Hub não conhece ficam como `________` para preenchimento manual.
 *
 * ATENÇÃO: textos genéricos, sem validade jurídica garantida — revisar com jurídico/CRMV antes de oferecer às clínicas.
 */

export type HubClinicalTermLibraryItem = {
  /** Identificador estável (usado para marcar «já importado» e versionar o modelo). */
  id: string;
  title: string;
  /** Categoria gravada no termo da clínica (preset ou texto livre). */
  category: string;
  /** Grupo de exibição na biblioteca. */
  group: string;
  description: string;
  body: string;
};

const BLANK = '________';

/** Identificação padrão do tutor e do animal. */
const ID_TUTOR =
  'Eu, {tutor}, CPF {cpf}, RG {rg}, telefone {telefone}, tutor(a) responsável pelo animal {pet} (espécie {especie}, raça {raca}, idade {idade}),';

const CLOSING = '{cidade}/{estado}, {data}.';

function termo(...paragraphs: string[]): string {
  return [...paragraphs, CLOSING].join('\n\n');
}

export const HUB_CLINICAL_TERM_LIBRARY_GROUPS = [
  'Consentimentos',
  'Alta e retirada',
  'Recusas',
  'Ciência de riscos',
  'Autorizações',
  'Óbito',
  'Responsabilidades',
  'Banho e tosa',
  'Hospedagem e creche',
  'Dados, imagem e financeiro',
] as const;

export const HUB_CLINICAL_TERM_LIBRARY: readonly HubClinicalTermLibraryItem[] = [
  // ───────────── Consentimentos ─────────────
  {
    id: 'consent-consulta',
    title: 'Termo de consentimento para consulta veterinária',
    category: 'consulta',
    group: 'Consentimentos',
    description: 'Autoriza o atendimento clínico, exame físico e condutas iniciais.',
    body: termo(
      `${ID_TUTOR} autorizo a realização de consulta veterinária pelo(a) médico(a) veterinário(a) {vet}, CRMV {crmv}, na {clinica}.`,
      'Declaro que fui informado(a) de que a consulta inclui anamnese, exame físico e, quando necessário, a solicitação de exames complementares e a indicação de tratamento, que serão discutidos comigo antes de sua realização e poderão gerar custos adicionais.',
      'Declaro ainda que prestei informações verdadeiras sobre o histórico, a alimentação, o uso de medicamentos e o comportamento do animal, ciente de que informações incompletas podem influenciar o diagnóstico e o tratamento.',
      'Motivo da consulta: {queixa}.',
    ),
  },
  {
    id: 'consent-procedimento',
    title: 'Termo de consentimento para procedimento veterinário',
    category: 'Procedimento',
    group: 'Consentimentos',
    description: 'Modelo genérico para procedimentos ambulatoriais.',
    body: termo(
      `${ID_TUTOR} autorizo a realização do procedimento: {procedimento}, a ser executado pela equipe da {clinica} sob responsabilidade de {vet}, CRMV {crmv}.`,
      'Declaro que recebi explicações claras sobre a finalidade do procedimento, seus benefícios esperados, os riscos possíveis, as alternativas existentes e os cuidados necessários antes e depois de sua realização, e que pude esclarecer todas as minhas dúvidas.',
      'Estou ciente de que nenhum procedimento está isento de riscos e de que a equipe poderá adotar condutas adicionais, se necessário, para preservar a vida e o bem-estar do animal.',
    ),
  },
  {
    id: 'consent-cirurgico',
    title: 'Termo de consentimento cirúrgico',
    category: 'cirurgia',
    group: 'Consentimentos',
    description: 'Autoriza o ato cirúrgico e as condutas intraoperatórias.',
    body: termo(
      `${ID_TUTOR} autorizo a realização do procedimento cirúrgico: {procedimento}, previsto para {data_cirurgia}, sob responsabilidade de {vet}, CRMV {crmv}, na {clinica}.`,
      'Fui informado(a) de que toda cirurgia envolve riscos inerentes ao ato cirúrgico e à anestesia, entre eles hemorragia, infecção, deiscência de sutura, reações adversas a medicamentos, complicações imprevisíveis e, em casos raros, óbito. Classificação de risco anestésico: {risco_asa}.',
      'Autorizo a equipe a adotar, durante o procedimento, as condutas que se mostrarem necessárias para preservar a vida do animal, inclusive alterar a técnica prevista, e entendo que custos adicionais poderão ser cobrados.',
      'Comprometo-me a seguir as orientações de jejum, de pós-operatório e de retorno que me forem passadas, ciente de que o descumprimento pode comprometer o resultado.',
    ),
  },
  {
    id: 'consent-anestesico',
    title: 'Termo de consentimento anestésico',
    category: 'anestesia',
    group: 'Consentimentos',
    description: 'Autoriza anestesia geral ou local e informa os riscos.',
    body: termo(
      `${ID_TUTOR} autorizo a realização de anestesia no animal para o procedimento: {procedimento}, conduzida por {vet}, CRMV {crmv}.`,
      'Fui informado(a) de que a anestesia, mesmo com avaliação prévia e monitoramento, envolve riscos como queda de pressão, alterações do ritmo cardíaco e respiratório, reações adversas a fármacos, vômito e regurgitação, e, em raras situações, parada cardiorrespiratória e óbito. Risco anestésico estimado: {risco_asa}.',
      'Declaro que informei de forma completa o histórico do animal, incluindo doenças, alergias, medicamentos em uso e a data e o horário da última alimentação, e que cumpri o jejum orientado pela equipe.',
      'Estou ciente de que exames pré-anestésicos reduzem os riscos e de que a decisão de não realizá-los é de minha responsabilidade.',
    ),
  },
  {
    id: 'consent-sedacao',
    title: 'Termo de consentimento para sedação',
    category: 'anestesia',
    group: 'Consentimentos',
    description: 'Sedação para exames, procedimentos ou manejo.',
    body: termo(
      `${ID_TUTOR} autorizo a sedação do animal para a finalidade de: {procedimento}, a ser realizada por {vet}, CRMV {crmv}.`,
      'Fui informado(a) de que a sedação é um procedimento que reduz a consciência e a movimentação do animal, permitindo exames ou procedimentos com mais segurança, mas que também envolve riscos, como reações adversas ao fármaco, depressão respiratória e cardiovascular, vômito e, raramente, óbito.',
      'Declaro que informei o histórico de saúde, as alergias e os medicamentos em uso, e que segui as orientações de jejum recebidas. Estou ciente de que o animal poderá permanecer sonolento por algumas horas e que devo mantê-lo em ambiente seguro e sob observação após a alta.',
    ),
  },
  {
    id: 'consent-internacao',
    title: 'Termo de consentimento para internação',
    category: 'internacao',
    group: 'Consentimentos',
    description: 'Autoriza a internação e define regras de visita e custos.',
    body: termo(
      `${ID_TUTOR} autorizo a internação do animal na {clinica}, a partir de {data_internacao}, pelo seguinte motivo: {motivo_internacao}.`,
      'Estou ciente de que durante a internação o animal receberá monitoramento, medicações, fluidoterapia, alimentação e os exames que a equipe considerar necessários, sob responsabilidade de {vet}, CRMV {crmv}.',
      'Fui informado(a) de que o quadro clínico pode se alterar e de que o animal pode evoluir de forma desfavorável, inclusive para óbito, mesmo com todos os cuidados prestados. Autorizo a equipe a tomar as condutas emergenciais necessárias e me comprometo a manter meus telefones de contato atualizados e atendê-los.',
      'Declaro ciência de que os custos da internação são cobrados conforme tabela da clínica, de que poderei receber estimativas de custo atualizadas e de que as visitas seguem horários e regras definidos pela clínica.',
    ),
  },
  {
    id: 'consent-vacinacao',
    title: 'Termo de consentimento para vacinação',
    category: 'Vacinação',
    group: 'Consentimentos',
    description: 'Autoriza a aplicação de vacinas e informa possíveis reações.',
    body: termo(
      `${ID_TUTOR} autorizo a aplicação da vacina {vacina}, lote {lote}, pelo(a) médico(a) veterinário(a) {vet}, CRMV {crmv}.`,
      'Declaro que o animal, até onde é de meu conhecimento, está saudável, sem sinais de doença, e que informei se houve reação a vacinas anteriores, uso de medicamentos imunossupressores, gestação ou outras condições relevantes.',
      'Fui informado(a) de que podem ocorrer reações como dor ou inchaço no local, febre, apatia, falta de apetite e, raramente, reações alérgicas graves, devendo procurar atendimento imediato se o animal apresentar vômito, inchaço de face, dificuldade para respirar ou prostração.',
      'Estou ciente de que a proteção completa depende do protocolo vacinal e de que a próxima dose está prevista para {proxima_dose}.',
    ),
  },
  {
    id: 'consent-transfusao',
    title: 'Termo de consentimento para transfusão sanguínea',
    category: 'Procedimento',
    group: 'Consentimentos',
    description: 'Transfusão de sangue ou hemocomponentes.',
    body: termo(
      `${ID_TUTOR} autorizo a realização de transfusão sanguínea (ou de hemocomponentes) no animal, sob responsabilidade de {vet}, CRMV {crmv}, na {clinica}.`,
      'Fui informado(a) de que a transfusão é indicada para tratar perdas de sangue ou anemia graves e de que, mesmo com a realização de testes de compatibilidade, podem ocorrer reações como febre, tremores, urticária, vômito, reações hemolíticas, sobrecarga de volume e, em casos raros, óbito.',
      'Estou ciente de que o sangue utilizado é obtido de doador avaliado pela clínica ou de banco de sangue, de que há custos relacionados a doador, testes e bolsa, e de que a transfusão não garante a recuperação do animal, pois a doença de base também precisa ser tratada.',
    ),
  },
  {
    id: 'consent-exames',
    title: 'Termo de consentimento para exames diagnósticos',
    category: 'Exames',
    group: 'Consentimentos',
    description: 'Exames laboratoriais, de imagem e outros métodos.',
    body: termo(
      `${ID_TUTOR} autorizo a realização dos seguintes exames: ${BLANK}${BLANK}${BLANK}, solicitados por {vet}, CRMV {crmv}.`,
      'Fui informado(a) sobre a finalidade de cada exame, o preparo necessário, os custos envolvidos e os possíveis riscos, que podem incluir estresse, necessidade de contenção, sedação ou anestesia em alguns casos, e reações a contrastes quando utilizados.',
      'Estou ciente de que nenhum exame é totalmente conclusivo por si só, de que resultados devem ser interpretados em conjunto com a avaliação clínica e de que podem ser necessários exames complementares ou repetições para se chegar a um diagnóstico.',
    ),
  },
  {
    id: 'consent-coleta',
    title: 'Termo de consentimento para coleta de material biológico',
    category: 'Exames',
    group: 'Consentimentos',
    description: 'Sangue, urina, fezes, secreções, biópsias e punções.',
    body: termo(
      `${ID_TUTOR} autorizo a coleta de material biológico do animal (${BLANK}${BLANK}), por {vet}, CRMV {crmv}, para fins de diagnóstico e acompanhamento clínico.`,
      'Fui informado(a) de que a coleta pode causar desconforto, formação de hematomas, sangramento local e, quando houver necessidade de contenção ou sedação, riscos associados a esses procedimentos.',
      'Autorizo o envio do material a laboratório parceiro para análise, ciente de que o animal e o tutor serão identificados no pedido e de que o descarte do material seguirá as normas sanitárias vigentes. Eventuais custos de envio e análise serão informados previamente.',
    ),
  },
  {
    id: 'consent-castracao',
    title: 'Termo de consentimento para castração',
    category: 'castracao',
    group: 'Consentimentos',
    description: 'Orquiectomia ou ovariohisterectomia eletivas.',
    body: termo(
      `${ID_TUTOR} autorizo a realização de castração (esterilização cirúrgica) no animal, em {data_cirurgia}, sob responsabilidade de {vet}, CRMV {crmv}, na {clinica}.`,
      'Fui informado(a) de que se trata de procedimento definitivo e irreversível, que envolve anestesia geral e cirurgia, com riscos como hemorragia, infecção, deiscência de pontos, hérnia, reações a medicamentos e, raramente, óbito. Risco anestésico: {risco_asa}.',
      'Declaro que fui orientado(a) sobre as vantagens e as possíveis consequências da castração, como alterações metabólicas, de peso e de comportamento, e sobre os cuidados de pós-operatório, como uso de colar ou roupa cirúrgica, restrição de atividade, medicações e retorno para avaliação.',
      'Declaro que o animal não tem histórico conhecido de acasalamento recente ou gestação que eu não tenha comunicado à equipe.',
    ),
  },
  {
    id: 'consent-eutanasia',
    title: 'Termo de consentimento para eutanásia',
    category: 'obito',
    group: 'Consentimentos',
    description: 'Autoriza a eutanásia, com indicação e ciência do procedimento.',
    body: termo(
      `${ID_TUTOR} autorizo, de forma livre e esclarecida, a realização da eutanásia do animal, a ser conduzida por {vet}, CRMV {crmv}, na {clinica}.`,
      'Declaro que o(a) médico(a) veterinário(a) me explicou o quadro clínico, o prognóstico e as alternativas existentes, e que a indicação da eutanásia visa evitar sofrimento irreversível ao animal, nos termos da Resolução CFMV nº 1.000/2012 e normas correlatas. Motivo/quadro: {diagnostico}.',
      'Estou ciente de que o procedimento é realizado com anestesia profunda seguida de agente que provoca a parada cardiorrespiratória, de que é irreversível e de que, após o óbito, posso optar por levar o corpo, cremação ou outra destinação permitida, conforme termo específico.',
      'Declaro ser o(a) único(a) responsável por esta decisão, que não houve coação e que sou o(a) legítimo(a) tutor(a) do animal.',
    ),
  },
  {
    id: 'consent-odontologico',
    title: 'Termo de consentimento para tratamento odontológico',
    category: 'Procedimento',
    group: 'Consentimentos',
    description: 'Profilaxia, tratamento periodontal e extrações.',
    body: termo(
      `${ID_TUTOR} autorizo a realização de tratamento odontológico no animal, que poderá incluir profilaxia, raspagem, polimento, radiografias e extrações dentárias, por {vet}, CRMV {crmv}.`,
      'Fui informado(a) de que o procedimento requer anestesia geral, com os riscos a ela associados, e de que a extensão real do tratamento só pode ser definida durante o procedimento, quando exames intraorais e radiografias podem indicar a necessidade de extrações não previstas. Autorizo, desde já, as extrações consideradas indispensáveis pela equipe.',
      'Estou ciente de que podem ocorrer sangramento, dor, inchaço e infecção, e de que a higiene bucal domiciliar e os retornos são fundamentais para a manutenção do resultado.',
    ),
  },
  {
    id: 'consent-quimioterapia',
    title: 'Termo de consentimento para quimioterapia',
    category: 'Procedimento',
    group: 'Consentimentos',
    description: 'Tratamento antineoplásico, riscos e cuidados com o tutor.',
    body: termo(
      `${ID_TUTOR} autorizo o início do tratamento quimioterápico no animal, para o diagnóstico de {diagnostico}, sob responsabilidade de {vet}, CRMV {crmv}.`,
      'Fui informado(a) sobre o protocolo proposto, a frequência das sessões, os exames de acompanhamento e os custos estimados. Estou ciente de que a quimioterapia pode causar efeitos adversos como queda de imunidade, vômito, diarreia, perda de apetite, queda de pelos e, em situações graves, risco à vida do animal, e de que a resposta ao tratamento varia e não pode ser garantida.',
      'Comprometo-me a comparecer às sessões e aos retornos, a administrar as medicações prescritas e a comunicar de imediato qualquer alteração no animal. Fui orientado(a) sobre os cuidados de manipulação de fezes, urina, vômito e secreções nos dias após a aplicação, para proteção de pessoas e de outros animais da casa.',
    ),
  },
  {
    id: 'consent-emergencial',
    title: 'Termo de consentimento para atendimento emergencial',
    category: 'Atendimento especial',
    group: 'Consentimentos',
    description: 'Atendimento de urgência com condutas imediatas.',
    body: termo(
      `${ID_TUTOR} autorizo a equipe da {clinica} a prestar atendimento emergencial ao animal, em {data}, às {hora}, sob responsabilidade de {vet}, CRMV {crmv}.`,
      'Estou ciente de que, em situações de emergência, as condutas podem ser iniciadas imediatamente, inclusive estabilização, administração de medicamentos, oxigenoterapia, acesso venoso e exames, antes da conclusão do orçamento detalhado, para preservar a vida do animal.',
      'Fui informado(a) de que o quadro é grave, de que o prognóstico pode ser reservado e de que o animal pode evoluir para óbito apesar de todos os esforços. Declaro ciência de que os custos do atendimento serão informados assim que possível e de que sou responsável pelo pagamento dos serviços prestados.',
    ),
  },
  {
    id: 'consent-domiciliar',
    title: 'Termo de consentimento para atendimento domiciliar',
    category: 'Atendimento especial',
    group: 'Consentimentos',
    description: 'Atendimento na residência do tutor, com limitações do local.',
    body: termo(
      `${ID_TUTOR} residente em {endereco}, autorizo a realização de atendimento veterinário domiciliar por {vet}, CRMV {crmv}, vinculado à {clinica}, em {data}.`,
      'Estou ciente de que o atendimento em domicílio possui limitações de estrutura, equipamentos e recursos de monitoramento, de que determinados exames e procedimentos podem exigir a transferência do animal para a clínica ou hospital, e de que o profissional poderá interromper o atendimento caso as condições de segurança não sejam adequadas.',
      'Comprometo-me a disponibilizar um ambiente seguro, limpo e com iluminação adequada, a manter os demais animais contidos e a estar presente durante todo o atendimento. Declaro ciência de que serão cobradas a taxa de deslocamento e os demais custos informados previamente.',
    ),
  },
  {
    id: 'consent-microchip',
    title: 'Termo de consentimento para implantação de microchip',
    category: 'Procedimento',
    group: 'Consentimentos',
    description: 'Implante subcutâneo e vinculação do número ao cadastro.',
    body: termo(
      `${ID_TUTOR} autorizo a implantação de microchip de identificação no animal, por {vet}, CRMV {crmv}, na {clinica}.`,
      'Fui informado(a) de que o microchip é implantado sob a pele, na região entre as escápulas, com agulha própria, e de que o procedimento pode causar desconforto breve, pequeno sangramento, inchaço ou, raramente, migração do dispositivo, infecção ou rejeição.',
      'Número do microchip: {microchip}.',
      'Declaro que as informações cadastrais fornecidas são verdadeiras e comprometo-me a mantê-las atualizadas junto ao serviço de registro, ciente de que o microchip só cumpre sua função de identificação se os dados do tutor estiverem corretos.',
    ),
  },

  // ───────────── Alta e retirada ─────────────
  {
    id: 'alta-medica',
    title: 'Termo de alta médica',
    category: 'alta',
    group: 'Alta e retirada',
    description: 'Registra a alta e as orientações pós-atendimento.',
    body: termo(
      `${ID_TUTOR} declaro que recebi o animal em alta médica em {data_alta}, após atendimento/internação na {clinica}, com acompanhamento de {vet}, CRMV {crmv}.`,
      'Recebi orientações verbais e/ou escritas sobre medicações (dose, horários e duração), alimentação, restrição de atividades, cuidados com curativos e sinais de alerta, e comprometo-me a segui-las integralmente e a retornar nas datas indicadas.',
      'Estou ciente de que a alta não significa cura definitiva e de que devo procurar atendimento imediato caso o animal apresente piora, vômitos persistentes, apatia, dor, dificuldade para respirar, sangramentos ou qualquer outra alteração.',
      'Diagnóstico/condição na alta: {diagnostico}.',
    ),
  },
  {
    id: 'alta-pedido-tutor',
    title: 'Termo de alta a pedido do tutor',
    category: 'alta',
    group: 'Alta e retirada',
    description: 'Retirada do animal por decisão do tutor, contra a recomendação.',
    body: termo(
      `${ID_TUTOR} solicito, por decisão própria, a alta do animal internado na {clinica}, em {data_alta}, contrariando a recomendação médica de {vet}, CRMV {crmv}, de manter o tratamento/internação.`,
      'Declaro que fui informado(a) de forma clara sobre o estado de saúde do animal, a necessidade de continuidade do tratamento e os riscos da interrupção, que incluem agravamento do quadro, sequelas, sofrimento e óbito.',
      'Assumo integralmente a responsabilidade pela decisão e pelos cuidados a partir deste momento, isentando a equipe e a clínica de responsabilidade por intercorrências decorrentes da saída antecipada, e comprometo-me a seguir as orientações de cuidados e retorno recebidas.',
      `Motivo declarado: ${BLANK}${BLANK}`,
    ),
  },
  {
    id: 'alta-retirada-sem-alta',
    title: 'Termo de retirada sem alta médica',
    category: 'alta',
    group: 'Alta e retirada',
    description: 'Retirada do animal antes da alta, por outro motivo que não a alta.',
    body: termo(
      `${ID_TUTOR} retiro o animal da {clinica} em {data}, às {hora}, sem alta médica, ciente de que o profissional {vet}, CRMV {crmv}, não considera o animal em condições de deixar os cuidados da clínica.`,
      'Declaro que fui devidamente informado(a) sobre o diagnóstico ({diagnostico}), o tratamento em andamento e os riscos da retirada, que podem levar ao agravamento do quadro e ao óbito do animal.',
      'Responsabilizo-me pelos cuidados e por quaisquer consequências a partir da retirada, bem como pelo pagamento dos serviços prestados até este momento.',
    ),
  },

  // ───────────── Recusas ─────────────
  {
    id: 'recusa-internacao',
    title: 'Termo de recusa de internação',
    category: 'Recusa',
    group: 'Recusas',
    description: 'Tutor recusa internação indicada pelo veterinário.',
    body: termo(
      `${ID_TUTOR} declaro que o(a) médico(a) veterinário(a) {vet}, CRMV {crmv}, indicou a internação do animal na {clinica} em {data}, em razão de: {motivo_internacao}.`,
      'Após ser informado(a) sobre a gravidade do quadro, o tratamento proposto e os riscos de não internar, que incluem piora clínica, sequelas e óbito, recuso a internação por decisão própria.',
      'Assumo a responsabilidade pelos cuidados do animal em domicílio e pelas consequências desta recusa, e comprometo-me a seguir as orientações fornecidas e a retornar imediatamente em caso de piora.',
    ),
  },
  {
    id: 'recusa-tratamento',
    title: 'Termo de recusa de tratamento',
    category: 'Recusa',
    group: 'Recusas',
    description: 'Recusa total ou parcial do tratamento proposto.',
    body: termo(
      `${ID_TUTOR} declaro que fui informado(a) por {vet}, CRMV {crmv}, em {data}, sobre o diagnóstico/suspeita de {diagnostico} e sobre o tratamento proposto.`,
      'Compreendi os benefícios esperados, os riscos e as alternativas, bem como as consequências de não tratar ou de tratar parcialmente, entre elas progressão da doença, sofrimento, sequelas e óbito.',
      `Mesmo assim, opto por recusar o seguinte tratamento: ${BLANK}${BLANK}.`,
      'Assumo a responsabilidade por esta decisão e isento a equipe da {clinica} de responsabilidade pelas consequências dela decorrentes.',
    ),
  },
  {
    id: 'recusa-exames',
    title: 'Termo de recusa de exames',
    category: 'Recusa',
    group: 'Recusas',
    description: 'Recusa de exames indicados para diagnóstico.',
    body: termo(
      `${ID_TUTOR} declaro que {vet}, CRMV {crmv}, indicou a realização dos seguintes exames em {data}: ${BLANK}${BLANK}${BLANK}.`,
      'Fui informado(a) de que sua realização é importante para confirmar o diagnóstico, definir o tratamento adequado e reduzir riscos, e de que a recusa pode levar a diagnóstico impreciso, tratamento inadequado, demora no cuidado e agravamento do quadro.',
      'Recuso a realização dos exames mencionados por decisão própria, assumindo a responsabilidade pelas consequências, e entendo que a conduta clínica será baseada apenas nas informações disponíveis.',
    ),
  },
  {
    id: 'recusa-cirurgia',
    title: 'Termo de recusa de procedimento cirúrgico',
    category: 'Recusa',
    group: 'Recusas',
    description: 'Recusa de cirurgia indicada.',
    body: termo(
      `${ID_TUTOR} declaro que {vet}, CRMV {crmv}, indicou o procedimento cirúrgico {procedimento} para o animal em {data}.`,
      'Fui esclarecido(a) sobre a indicação, os riscos da cirurgia e os riscos de não operar, que podem incluir progressão da doença, dor, complicações graves e óbito, bem como sobre as alternativas de tratamento disponíveis.',
      'Recuso a realização da cirurgia por decisão própria, assumindo a responsabilidade pelas consequências, e comprometo-me a manter o acompanhamento veterinário conforme as orientações recebidas.',
    ),
  },

  // ───────────── Ciência de riscos ─────────────
  {
    id: 'ciencia-riscos',
    title: 'Termo de ciência de riscos e complicações',
    category: 'Ciência',
    group: 'Ciência de riscos',
    description: 'Ciência de riscos inerentes ao tratamento ou procedimento.',
    body: termo(
      `${ID_TUTOR} declaro ter sido informado(a) por {vet}, CRMV {crmv}, sobre os riscos e as possíveis complicações relacionadas a: {procedimento} / {diagnostico}.`,
      'Estou ciente de que a medicina veterinária é uma atividade de meio, e não de resultado, de que a resposta de cada animal pode variar e de que, mesmo com a melhor técnica e todos os cuidados, podem ocorrer eventos adversos imprevisíveis, inclusive o óbito.',
      'Tive a oportunidade de fazer perguntas e todas foram respondidas de forma satisfatória.',
    ),
  },
  {
    id: 'ciencia-prognostico',
    title: 'Termo de ciência de prognóstico reservado',
    category: 'Ciência',
    group: 'Ciência de riscos',
    description: 'Ciência de gravidade do quadro e incerteza da evolução.',
    body: termo(
      `${ID_TUTOR} declaro ter sido informado(a) por {vet}, CRMV {crmv}, em {data}, de que o animal apresenta quadro de {diagnostico}, com prognóstico reservado.`,
      'Compreendo que isso significa que há risco real de que o animal não responda ao tratamento e de que o quadro evolua desfavoravelmente, inclusive para óbito, ainda que sejam empregados todos os recursos disponíveis.',
      'Estou ciente de que não há garantia de resultado e de que a equipe manterá informações atualizadas sobre a evolução do animal.',
    ),
  },

  // ───────────── Autorizações ─────────────
  {
    id: 'aut-transferencia',
    title: 'Termo de autorização para transferência hospitalar',
    category: 'Autorização',
    group: 'Autorizações',
    description: 'Transferência para outro hospital ou clínica.',
    body: termo(
      `${ID_TUTOR} autorizo a transferência do animal da {clinica} para o seguinte estabelecimento: ${BLANK}${BLANK}${BLANK}, em {data}, às {hora}, por indicação de {vet}, CRMV {crmv}.`,
      'Motivo da transferência: {diagnostico}.',
      'Estou ciente de que o transporte pode oferecer riscos ao animal, de que a {clinica} repassará o resumo do caso ao estabelecimento receptor e de que, a partir da chegada, a responsabilidade pelo atendimento passa à equipe do novo local. Declaro ciência de que os custos do transporte e do novo atendimento são de minha responsabilidade.',
    ),
  },
  {
    id: 'aut-medicamentos',
    title: 'Termo de autorização para administração de medicamentos',
    category: 'Autorização',
    group: 'Autorizações',
    description: 'Autoriza a equipe a medicar conforme prescrição.',
    body: termo(
      `${ID_TUTOR} autorizo a equipe da {clinica} a administrar ao animal os medicamentos prescritos por {vet}, CRMV {crmv}, nas doses e vias indicadas.`,
      'Declaro que informei alergias, reações anteriores e todos os medicamentos e suplementos em uso, e fui orientado(a) sobre possíveis efeitos colaterais. Autorizo ajustes de dose, troca de fármacos e inclusão de medicações necessárias à segurança e ao bem-estar do animal, comunicando-me sempre que possível.',
    ),
  },

  // ───────────── Óbito ─────────────
  {
    id: 'obito-necropsia',
    title: 'Termo de autorização para necropsia',
    category: 'obito',
    group: 'Óbito',
    description: 'Autoriza exame post mortem para esclarecer a causa.',
    body: termo(
      `${ID_TUTOR} autorizo a realização de necropsia no animal, falecido em {data_obito}, às {hora_obito}, pela equipe da {clinica} ou por laboratório indicado por {vet}, CRMV {crmv}.`,
      'Fui informado(a) de que o procedimento consiste em exame interno do corpo, com possível coleta de amostras de órgãos e tecidos para análise, e de que seu objetivo é esclarecer a causa do óbito e contribuir para a saúde de outros animais.',
      'Estou ciente de que o corpo poderá apresentar incisões e de que, após o exame, a destinação será definida conforme o termo específico. Os custos serão informados previamente.',
    ),
  },
  {
    id: 'obito-destinacao',
    title: 'Termo de destinação do corpo do animal',
    category: 'obito',
    group: 'Óbito',
    description: 'Registra a opção do tutor sobre o destino do corpo.',
    body: termo(
      `${ID_TUTOR} declaro que, em razão do óbito do animal em {data_obito}, às {hora_obito}, opto pela seguinte destinação do corpo (marcar uma opção):`,
      '( ) Retirada do corpo pelo tutor, que assume a responsabilidade pelo sepultamento em local permitido e conforme a legislação sanitária e ambiental.\n( ) Cremação individual, com devolução das cinzas.\n( ) Cremação coletiva, sem devolução das cinzas.\n( ) Recolhimento pelo serviço de resíduos da clínica, conforme normas sanitárias.',
      'Estou ciente de que o corpo não pode ser descartado em lixo comum, em terrenos ou em vias públicas, e de que a clínica não se responsabiliza por destinação diferente da aqui indicada após a retirada.',
    ),
  },
  {
    id: 'obito-ciencia',
    title: 'Termo de ciência de óbito',
    category: 'obito',
    group: 'Óbito',
    description: 'Comunica o óbito e a causa conhecida ao tutor.',
    body: termo(
      `${ID_TUTOR} declaro que fui informado(a) por {vet}, CRMV {crmv}, do óbito do animal ocorrido em {data_obito}, às {hora_obito}.`,
      'Tipo: {tipo_obito}. Causa informada: {causa_obito}.',
      'Declaro que recebi as explicações sobre o ocorrido e tive a oportunidade de esclarecer minhas dúvidas, e que a destinação do corpo será registrada em termo próprio.',
    ),
  },
  {
    id: 'obito-cremacao',
    title: 'Termo de autorização para cremação',
    category: 'obito',
    group: 'Óbito',
    description: 'Autoriza cremação individual ou coletiva.',
    body: termo(
      `${ID_TUTOR} autorizo a cremação do corpo do animal, falecido em {data_obito}, por meio de empresa especializada contratada pela {clinica}.`,
      'Modalidade escolhida:\n( ) Individual, com devolução das cinzas\n( ) Coletiva, sem devolução das cinzas',
      'Estou ciente de que o procedimento é irreversível, de que os custos serão informados previamente e de que, na modalidade individual, as cinzas serão entregues em urna ao tutor ou a pessoa por ele autorizada, no prazo informado pela empresa.',
    ),
  },

  // ───────────── Responsabilidades ─────────────
  {
    id: 'resp-continuidade',
    title: 'Termo de responsabilidade pela continuidade do tratamento',
    category: 'Responsabilidade',
    group: 'Responsabilidades',
    description: 'Compromisso do tutor com medicações, retornos e cuidados.',
    body: termo(
      `${ID_TUTOR} comprometo-me a dar continuidade ao tratamento do animal conforme as orientações de {vet}, CRMV {crmv}, que incluem medicações, alimentação, cuidados domiciliares e retornos.`,
      'Declaro ciência de que o abandono ou a interrupção do tratamento pode levar ao agravamento do quadro, a sequelas e ao óbito, e de que devo comunicar a clínica imediatamente em caso de dúvida, intercorrência ou impossibilidade de cumprir alguma orientação.',
      `Data do próximo retorno: ${BLANK}.`,
    ),
  },
  {
    id: 'resp-retirada',
    title: 'Termo de responsabilidade pela retirada do animal',
    category: 'Responsabilidade',
    group: 'Responsabilidades',
    description: 'Prazo de retirada e autorização de terceiro.',
    body: termo(
      `${ID_TUTOR} comprometo-me a retirar o animal da {clinica} até ${BLANK}, no horário de funcionamento do estabelecimento.`,
      `Autorizo a retirada pela pessoa abaixo identificada: nome ${BLANK}${BLANK}, documento ${BLANK}.`,
      'Estou ciente de que animais não retirados no prazo combinado poderão gerar cobrança de diárias de permanência, e de que o abandono, caracterizado pela não retirada após tentativas de contato, poderá ser comunicado aos órgãos competentes, nos termos da legislação aplicável.',
    ),
  },

  // ───────────── Banho e tosa ─────────────
  {
    id: 'banho-tosa',
    title: 'Termo de autorização para banho e tosa',
    category: 'Banho e tosa',
    group: 'Banho e tosa',
    description: 'Autoriza o serviço e informa riscos e condições do animal.',
    body: termo(
      `${ID_TUTOR} autorizo a realização de banho e/ou tosa no animal, na {clinica}, em {data}.`,
      'Declaro que informei sobre alergias, doenças de pele, problemas cardíacos, respiratórios, articulares ou comportamentais, bem como feridas, nódulos ou parasitas do animal. Estou ciente de que animais idosos, braquicefálicos, ansiosos ou com doenças prévias podem apresentar estresse, desconforto respiratório e outras intercorrências durante o serviço.',
      'Fui informado(a) de que pequenos acidentes, como cortes, irritações de pele e reações a produtos, podem ocorrer apesar de todos os cuidados, e de que a equipe poderá interromper o serviço para preservar a segurança do animal, comunicando-me em seguida. Autorizo o atendimento veterinário emergencial, se necessário, sob minha responsabilidade financeira.',
    ),
  },
  {
    id: 'banho-tosa-embolada',
    title: 'Termo de autorização para tosa de pelagem embolada',
    category: 'Banho e tosa',
    group: 'Banho e tosa',
    description: 'Tosa rente por nós e emaranhados.',
    body: termo(
      `${ID_TUTOR} autorizo a tosa rente da pelagem do animal, em {data}, por apresentar nós, emaranhados ou pelos embolados que não podem ser desfeitos sem causar dor ou lesão.`,
      'Estou ciente de que a retirada dos nós pode ser feita em máquina muito rente, deixando a pele exposta, e de que o animal pode apresentar vermelhidão, sensibilidade, pequenas lesões já existentes sob o emaranhado e, nos dias seguintes, maior sensibilidade ao frio, ao sol e ao atrito.',
      'Declaro que não será possível manter o desenho ou o comprimento de pelagem habituais e que o crescimento do pelo ocorrerá gradualmente, conforme o ritmo do animal.',
    ),
  },
  {
    id: 'banho-desembolo',
    title: 'Termo de ciência de riscos de desembolo',
    category: 'Banho e tosa',
    group: 'Banho e tosa',
    description: 'Riscos do desembolo manual de pelagem.',
    body: termo(
      `${ID_TUTOR} declaro ciência de que o desembolo (retirada manual de nós) da pelagem do animal, solicitado em {data}, é um procedimento demorado e doloroso, que pode causar estresse, vermelhidão, escoriações e sangramento na pele, especialmente em animais com pelagem muito embolada.`,
      'Estou ciente de que o serviço poderá ser interrompido a qualquer momento, por segurança e bem-estar do animal, com complementação por tosa rente, e de que o tempo extra e o custo do desembolo serão cobrados conforme tabela da clínica.',
    ),
  },
  {
    id: 'banho-riscos-esteticos',
    title: 'Termo de ciência de riscos estéticos',
    category: 'Banho e tosa',
    group: 'Banho e tosa',
    description: 'Limitações do resultado estético da tosa e do banho.',
    body: termo(
      `${ID_TUTOR} declaro ciência de que o resultado estético do banho e da tosa depende das condições da pelagem, da pele, do temperamento e da tolerância do animal, e de que pode diferir do esperado ou de fotos de referência.`,
      'Estou ciente de que podem ocorrer variações de tonalidade, falhas na tosa, irritação passageira da pele, vermelhidão e, em animais de pelagem danificada, quebra de pelos ou manchas, sem que isso caracterize falha do serviço.',
    ),
  },

  // ───────────── Hospedagem e creche ─────────────
  {
    id: 'hosp-hospedagem',
    title: 'Termo de autorização para hospedagem',
    category: 'Hospedagem',
    group: 'Hospedagem e creche',
    description: 'Regras, vacinas obrigatórias, saúde e custos da hospedagem.',
    body: termo(
      `${ID_TUTOR} autorizo a hospedagem do animal na {clinica}, no período de ${BLANK} a ${BLANK}.`,
      'Declaro que o animal está com vacinas, vermifugação e controle de parasitas em dia, que não apresenta sinais de doença contagiosa e que informei dieta, medicações, alergias e comportamento. Estou ciente de que o descumprimento dessas condições pode levar à recusa da hospedagem.',
      'Fui informado(a) de que mudança de ambiente pode causar estresse, perda de apetite e alterações de comportamento, de que a clínica não se responsabiliza por doenças preexistentes ou latentes, e de que o animal poderá ser mantido em área separada para sua segurança e a dos demais.',
      'Comprometo-me a pagar as diárias e despesas extras e a retirar o animal na data combinada, ciente de que o atraso gera cobrança adicional.',
    ),
  },
  {
    id: 'hosp-creche',
    title: 'Termo de autorização para creche',
    category: 'Hospedagem',
    group: 'Hospedagem e creche',
    description: 'Permanência diurna com convívio e atividades.',
    body: termo(
      `${ID_TUTOR} autorizo a permanência do animal na creche da {clinica}, nos dias e horários ${BLANK}${BLANK}.`,
      'Declaro que o animal está com vacinas e controle de parasitas em dia, que é dócil e sociável, e que informei qualquer histórico de agressividade, medo, doenças ou restrições. Estou ciente de que animais que apresentem comportamento de risco para si ou para outros poderão ser retirados do convívio ou ter a creche suspensa.',
      'Fui informado(a) de que o convívio entre animais envolve riscos de brigas, arranhões, mordidas, estresse e transmissão de doenças, apesar do monitoramento permanente, e autorizo o atendimento veterinário necessário em caso de intercorrência.',
    ),
  },
  {
    id: 'hosp-socializacao',
    title: 'Termo de autorização para socialização',
    category: 'Hospedagem',
    group: 'Hospedagem e creche',
    description: 'Atividades de convívio com outros animais.',
    body: termo(
      `${ID_TUTOR} autorizo a participação do animal em atividades de socialização com outros animais e com a equipe da {clinica}, em {data}.`,
      'Estou ciente de que as atividades são supervisionadas, mas que o contato entre animais pode resultar em brigas, mordidas, arranhões, estresse e contágio de doenças. Declaro que informei o histórico de comportamento do animal e que ele está com a vacinação e o controle de parasitas em dia.',
      'Autorizo a equipe a interromper a atividade ou separar o animal sempre que julgar necessário para a segurança de todos.',
    ),
  },
  {
    id: 'hosp-transporte',
    title: 'Termo de autorização para transporte animal',
    category: 'Hospedagem',
    group: 'Hospedagem e creche',
    description: 'Transporte de ida e volta pela clínica.',
    body: termo(
      `${ID_TUTOR} autorizo a {clinica} a realizar o transporte do animal entre o endereço {endereco} e o estabelecimento, nos dias e horários combinados.`,
      'Declaro estar ciente de que o animal será transportado em caixa de transporte ou outro dispositivo seguro, e de que o deslocamento pode causar estresse, enjoo, vômito e outros desconfortos. Informei qualquer condição de saúde ou comportamento que possa influenciar a segurança do transporte.',
      'Comprometo-me a estar disponível no horário combinado para a entrega ou o recebimento do animal, ciente de que atrasos e tentativas frustradas poderão gerar cobranças adicionais.',
    ),
  },
  {
    id: 'hosp-emergencia',
    title: 'Termo de autorização para atendimento veterinário emergencial durante hospedagem',
    category: 'Hospedagem',
    group: 'Hospedagem e creche',
    description: 'Autoriza condutas de urgência enquanto o tutor está ausente.',
    body: termo(
      `${ID_TUTOR} autorizo, durante o período de hospedagem do animal na {clinica}, que ele receba atendimento veterinário emergencial caso apresente qualquer intercorrência de saúde.`,
      `Autorizo a equipe a realizar consultas, exames, internação e procedimentos necessários para preservar a vida e o bem-estar do animal, inclusive sem contato prévio comigo, quando não for possível localizar-me a tempo. Tentaremos contato pelos telefones: ${BLANK} / ${BLANK}.`,
      'Estou ciente de que todos os custos decorrentes do atendimento serão de minha responsabilidade e de que, em caso de gravidade, o animal poderá ser encaminhado a hospital de referência.',
    ),
  },
  {
    id: 'hosp-pertences',
    title: 'Termo de responsabilidade por pertences',
    category: 'Hospedagem',
    group: 'Hospedagem e creche',
    description: 'Lista de pertences do animal deixados na clínica.',
    body: termo(
      `${ID_TUTOR} declaro ter deixado com a {clinica} os seguintes pertences do animal, em {data}:`,
      `${BLANK}${BLANK}${BLANK}${BLANK}\n${BLANK}${BLANK}${BLANK}${BLANK}`,
      'Estou ciente de que a clínica zelará pelos itens listados, mas não se responsabiliza por desgaste, danos causados pelo próprio animal, extravio de itens não relacionados neste termo ou objetos de valor. Comprometo-me a retirar os pertences junto com o animal.',
    ),
  },

  // ───────────── Dados, imagem e financeiro ─────────────
  {
    id: 'dados-imagem',
    title: 'Termo de autorização de uso de imagem',
    category: 'Dados e imagem',
    group: 'Dados, imagem e financeiro',
    description: 'Fotos e vídeos do animal (e do tutor) em redes e materiais.',
    body: termo(
      `${ID_TUTOR} autorizo a {clinica} a registrar e utilizar fotografias e vídeos do animal e de minha imagem quando estiver presente, em redes sociais, site e materiais de divulgação, sem fins de lucro direto e sem identificação de dados sensíveis.`,
      'A autorização é gratuita, válida por prazo indeterminado, e posso revogá-la a qualquer momento mediante solicitação por escrito, sem prejuízo do uso já realizado até então.',
    ),
  },
  {
    id: 'dados-lgpd',
    title: 'Termo de consentimento para tratamento de dados pessoais',
    category: 'Dados e imagem',
    group: 'Dados, imagem e financeiro',
    description: 'Consentimento LGPD para dados do tutor e do animal.',
    body: termo(
      `${ID_TUTOR} consinto, nos termos da Lei nº 13.709/2018 (LGPD), que a {clinica} trate meus dados pessoais (nome, CPF, RG, telefone, endereço e e-mail) e os dados do animal, para fins de cadastro, atendimento, emissão de documentos, cobrança, comunicação e cumprimento de obrigações legais e regulatórias.`,
      'Estou ciente de que posso solicitar acesso, correção, anonimização, portabilidade ou eliminação dos meus dados, e revogar este consentimento, por meio dos canais de atendimento da clínica, e de que alguns dados poderão ser mantidos pelo prazo exigido por lei, como os prontuários.',
      'Autorizo o compartilhamento dos dados estritamente necessários com laboratórios, hospitais de referência, serviços de cremação e prestadores essenciais ao atendimento.',
    ),
  },
  {
    id: 'financeiro-responsabilidade',
    title: 'Termo de responsabilidade financeira',
    category: 'Financeiro',
    group: 'Dados, imagem e financeiro',
    description: 'Responsabilidade pelo pagamento de serviços e orçamentos.',
    body: termo(
      `${ID_TUTOR} assumo a responsabilidade financeira pelos serviços, procedimentos, exames, medicamentos e internação prestados ao animal pela {clinica}.`,
      'Declaro ter sido informado(a) sobre os valores estimados, ciente de que orçamentos são previsões e podem ser alterados em razão da evolução do quadro clínico, de condutas necessárias ou de intercorrências, e de que serei comunicado(a) sempre que possível.',
      `Forma de pagamento: ${BLANK}${BLANK}. Valor estimado: R$ ${BLANK}.`,
      'Estou ciente de que a retirada do animal está condicionada à quitação dos valores devidos, e de que a inadimplência poderá gerar cobrança de encargos e medidas legais cabíveis.',
    ),
  },
];

export function hubClinicalTermLibraryByGroup(): {
  group: string;
  items: HubClinicalTermLibraryItem[];
}[] {
  return HUB_CLINICAL_TERM_LIBRARY_GROUPS.map((group) => ({
    group,
    items: HUB_CLINICAL_TERM_LIBRARY.filter((i) => i.group === group),
  })).filter((g) => g.items.length > 0);
}

function normTitle(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/** Itens da biblioteca cujo título já existe entre os termos da clínica. */
export function hubClinicalTermLibraryImportedIds(
  existingTitles: readonly string[],
): Set<string> {
  const titles = new Set(existingTitles.map(normTitle));
  return new Set(
    HUB_CLINICAL_TERM_LIBRARY.filter((i) => titles.has(normTitle(i.title))).map((i) => i.id),
  );
}
