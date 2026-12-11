import { useEffect, useState } from 'react';
import { fetchCollectionData } from './api';
import { FormField } from '../types';

export type RecruitmentField = FormField;

export interface SiteConfig {
  cloudinaryEnabled?: boolean;
  recruitment: {
    isOpen: boolean;
    badge: string;
    heading: string;
    notice: string;
    openHeading?: string;
    openNotice?: string;
    applyLink: string;
    submitUrl?: string;
    sheetUrl?: string;
    registerButtonLabel?: string;
    submitButtonLabel?: string;
    oneSubmissionPerIp?: boolean;
    blockVpn?: boolean;
    showResultsAfterEnd?: boolean;
    formFields?: FormField[];
  };
  contact: {
    email: string;
    phone?: string;
    location: string;
    linkedin: string;
    instagram: string;
    youtube: string;
    whatsapp: string;
  };
}

export const DEFAULT_SITE_CONFIG: SiteConfig = {
  recruitment: {
    isOpen: false,
    badge: '// INTAKE PROTOCOL LOCKED //',
    heading: 'COMING SOON',
    notice: 'Recruitment window is currently closed.',
    applyLink: '',
  },
  contact: {
    email: 'greeninnovationclubmsit@gmail.com',
    location:
      'Meghnad Saha Institute of Technology\nBehind Urbana Complex Near,\nRuby General Hospital,\nAnandapur Rd, Uchhepota,\nKolkata, West Bengal 700150',
    linkedin: 'https://www.linkedin.com/company/greenovation-club-meghnad-saha-institute-of-technology/',
    instagram: 'https://www.instagram.com/greenovation_msit/',
    youtube: 'https://www.youtube.com/@GreenovationClubofMSIT',
    whatsapp: 'https://chat.whatsapp.com/KVp2Tux6jLn2gCncLAYRgE',
  },
};

export function useSiteConfig(): SiteConfig {
  const [config, setConfig] = useState<SiteConfig>(DEFAULT_SITE_CONFIG);

  useEffect(() => {
    fetchCollectionData<Partial<SiteConfig>>('site_config', '/data/site_config.json')
      .then((data) => {
        if (!data) return;
        setConfig({
          ...DEFAULT_SITE_CONFIG,
          ...data,
          recruitment: {
            ...DEFAULT_SITE_CONFIG.recruitment,
            ...(data.recruitment || {}),
          },
          contact: {
            ...DEFAULT_SITE_CONFIG.contact,
            ...(data.contact || {}),
          },
        });
      })
      .catch(() => {});
  }, []);

  return config;
}

