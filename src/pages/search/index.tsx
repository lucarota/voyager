import { createRoot } from 'react-dom/client';

import '@/assets/styles/tailwind.css';
import { LanguageProvider } from '@/contexts/LanguageContext';
import { prepareExtensionPageLanguage } from '@/utils/extensionPageLanguage';

import { SearchPage } from './SearchPage';
import './index.css';

async function init() {
  const initialLanguage = await prepareExtensionPageLanguage();
  const container = document.querySelector('#__root');
  if (!container) throw new Error("Can't find Multi-Account Search root element");
  createRoot(container).render(
    <LanguageProvider initialLanguage={initialLanguage}>
      <SearchPage />
    </LanguageProvider>,
  );
}

void init();
