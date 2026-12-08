import type { ComponentProps, ReactNode } from 'react';

import { Search } from 'lucide-react';

import { DarkModeToggle } from '@/components/DarkModeToggle';
import { LanguageSwitcher } from '@/components/LanguageSwitcher';
import { VoyagerWordmark } from '@/components/VoyagerWordmark';
import { MULTI_SEARCH_MESSAGES } from '@/features/plugins/builtin/multiAccountSearch/types';
import type { TranslationKey } from '@/utils/translations';

import { ThemeColorButton } from './ThemeColorButton';

/**
 * The popup's title row, with the search and table of contents under it as
 * `children`. It stays at the top while the settings scroll beneath it.
 */
export function PopupHeader({
  themePicker,
  t,
  children,
}: {
  themePicker: ComponentProps<typeof ThemeColorButton>;
  t: (key: TranslationKey) => string;
  children?: ReactNode;
}) {
  const openMultiSearch = () => {
    void chrome.runtime?.sendMessage?.({ type: MULTI_SEARCH_MESSAGES.openPage })?.catch(() => {});
  };

  return (
    <header
      data-popup-header
      className="bg-background/85 border-border/60 sticky top-0 z-20 border-b backdrop-blur-md"
    >
      <div className="flex items-center justify-between px-5 pt-4 pb-3">
        <h1 className="text-primary">
          <VoyagerWordmark label={t('extName')} height={18} />
        </h1>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={openMultiSearch}
            title="Multi-Account AI Search (Ctrl+Shift+.)"
            aria-label="Multi-Account AI Search"
            className="text-muted-foreground hover:bg-accent hover:text-foreground inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors"
          >
            <Search className="h-4 w-4" aria-hidden="true" />
          </button>
          <DarkModeToggle />
          <ThemeColorButton {...themePicker} />
          <LanguageSwitcher />
        </div>
      </div>
      {children && <div className="px-5 pb-2.5">{children}</div>}
    </header>
  );
}
