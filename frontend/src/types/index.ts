/**
 * Constants for Greenovation Club Website
 */

export type FormFieldType = 'text' | 'email' | 'tel' | 'textarea' | 'select' | 'radio' | 'checkbox' | 'poll';

export interface FormField {
  id: string;
  label: string;
  type: FormFieldType;
  required?: boolean;
  allowMultiple?: boolean;
  maxSelections?: number | null;
  exactSelections?: boolean;
  placeholder?: string;
  image?: string;
  options?: string[];
  optionImages?: Record<string, string>;
}

export interface EventFormConfig {
  heading?: string;
  notice?: string;
  sheetUrl?: string;
  registerButtonLabel?: string;
  submitButtonLabel?: string;
  oneSubmissionPerIp?: boolean;
  blockVpn?: boolean;
  showResultsAfterEnd?: boolean;
  resultsPublished?: boolean;
  formFields?: FormField[];
}

export interface Event {
  id: string;
  title: string;
  description: string;
  startTime: number;
  endTime: number;
  location: string;
  image: string;
  longDescription: string;
  hasForm?: boolean;
  registerButtonLabel?: string;
  redirectUrl?: string;
  formConfig?: EventFormConfig;
}

export interface Member {
  id: string;
  name: string;
  role: string;
  image: string;
  category: 'core' | 'advisor' | 'faculty' | 'executive' | 'past';
  legacy?: 'founder';
  tenure?: string | { startDate: string; endDate: string };
  socials: {
    twitter?: string;
    linkedin?: string;
    github?: string;
    [key: string]: string | undefined;
  };
}

export interface SubEvent {
  id: string;
  title: string;
  description: string;
  date?: string;
  image?: string;
  link?: string;
}

export interface Achievement {
  id: string;
  year: string;
  title: string;
  description: string;
  icon: string;
  type: 'single' | 'grouped';
  image?: string;
  longDescription?: string;
  link?: string;
  subEvents?: SubEvent[];
}

export interface Magazine {
  id: string;
  title: string;
  edition: string;
  year: string | { startDate: string; endDate: string };
  coverImage: string;
  pdfUrl: string;
  description?: string;
}

