export type ProductStatus = 'live' | 'coming_soon';

export type LiveProduct = {
  id: 'hub';
  name: 'PetMi Hub';
  status: 'live';
  headline: string;
  description: string;
  logoSrc: string;
  marketingUrl: string;
  accessUrl: string;
  benefits: string[];
  screenshotSrc: string;
};

export type ComingSoonProduct = {
  id: 'match' | 'shift';
  name: string;
  status: 'coming_soon';
  headline: string;
  description: string;
  logoSrc: string;
  markSrc: string;
  visualSrc: string;
};

export type Product = LiveProduct | ComingSoonProduct;

export const site = {
  name: 'PetMi',
  origin: 'https://petmi.app',
  title: 'PetMi — Tecnologia para o universo pet',
  description:
    'Tecnologia para transformar negócios, conectar pessoas e criar novas possibilidades para quem vive o mundo pet.',
  eyebrow: 'Um ecossistema. Infinitas possibilidades.',
  heroHeadlineBefore: 'O universo pet, ',
  heroHeadlineHighlight: 'mais conectado.',
  heroDescription:
    'Tecnologia para transformar negócios, conectar pessoas e criar novas possibilidades para quem vive o mundo pet.',
  instagram: 'https://www.instagram.com/petmiverso/',
  ladybug: 'https://www.ladybugcare.com.br/',
  footerBlurb:
    'Tecnologia para o universo pet — conectando negócios, profissionais, tutores e animais.',
  anchors: {
    top: '#topo',
    products: '#produtos',
    about: '#sobre',
    future: '#futuro',
  },
  productsSection: {
    title: 'Diferentes soluções. Um mesmo propósito.',
    description:
      'Conheça as soluções que estão transformando a maneira como o universo pet trabalha, cuida e se conecta.',
  },
  products: {
    hub: {
      id: 'hub',
      name: 'PetMi Hub',
      status: 'live',
      headline: 'Seu negócio pet, em um só lugar.',
      description:
        'Plataforma de gestão para empresas do mercado pet organizarem a rotina, a equipe e o cuidado em um só fluxo.',
      logoSrc: '/brand/petmi-hub.svg',
      marketingUrl: 'https://hub.petmi.app/',
      accessUrl: 'https://hub.petmi.app/login',
      screenshotSrc: '/media/hub-agenda.jpg',
      benefits: [
        'Organize a agenda da clínica, do salão e da hospedagem',
        'Acompanhe a operação do dia com clareza',
        'Cuide do fluxo clínico e do atendimento',
        'Controle financeiro, caixa e estoque juntos',
      ],
    } satisfies LiveProduct,
    match: {
      id: 'match',
      name: 'PetMi Match',
      status: 'coming_soon',
      headline: 'Encontros que transformam vidas.',
      description:
        'Plataforma voltada à adoção responsável, conectando pets, tutores, ONGs e protetores.',
      logoSrc: '/brand/petmi-match.png',
      markSrc: '/brand/petmi-match-mark.png',
      visualSrc: '/media/match-editorial.jpg',
    } satisfies ComingSoonProduct,
    shift: {
      id: 'shift',
      name: 'PetMi Shift',
      status: 'coming_soon',
      headline: 'Conectando talentos a novas oportunidades.',
      description:
        'Plataforma que aproxima profissionais e empresas do mercado pet através de oportunidades, plantões e demandas de trabalho.',
      logoSrc: '/brand/petmi-shift.svg',
      markSrc: '/brand/petmi-shift-mark.svg',
      visualSrc: '/media/shift-editorial.png',
    } satisfies ComingSoonProduct,
  },
  about: {
    headline: 'Nascemos da realidade. Construímos para o futuro.',
    paragraphs: [
      'Acreditamos que a tecnologia deve facilitar a vida de quem cuida, trabalha e empreende no universo pet.',
      'A PetMi nasceu da união entre a experiência no mercado pet e a paixão por desenvolver tecnologia. Criamos soluções a partir de necessidades reais, pensando em novas maneiras de conectar pessoas, negócios e animais.',
    ],
    pillars: [
      {
        title: 'Propósito',
        text: 'Pessoas e animais no centro de tudo.',
      },
      {
        title: 'Inovação',
        text: 'Tecnologia que resolve problemas reais.',
      },
      {
        title: 'Conexão',
        text: 'Um universo de possibilidades compartilhadas.',
      },
    ],
    ladybugCredit: 'Uma criação da Ladybug Labs.',
    ladybugDetail:
      'Empresa de tecnologia dedicada a desenvolver aplicações e plataformas digitais.',
  },
  future: {
    headline: 'Estamos apenas começando.',
    description: 'Novas ideias. Novas conexões. Novas formas de transformar o universo pet.',
    cta: 'Faça parte dessa história',
  },
} as const;

export const productList: Product[] = [
  site.products.hub,
  site.products.match,
  site.products.shift,
];
