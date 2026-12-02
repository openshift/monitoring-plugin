import {
  FormGroupLabelHelp,
  FormHelperText,
  HelperText,
  HelperTextItem,
  Popover,
} from '@patternfly/react-core';
import { useTranslation } from 'react-i18next';

import type { RuleMessage } from '@/features/alert-management-api/pages/create-alert-rule-page/utils/validate';

/**
 * Renders a validator's message key; the copy is resolved here, at display.
 * The prop stays `RuleMessage`: a finite union is what lets i18next-cli
 * resolve `t(message)`. Widening it to `string` silently drops every
 * validator message from the catalog on the next `npm run i18n`.
 */
export const FieldError = ({ message, id }: { message: RuleMessage | null; id?: string }) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);

  if (message === null) {
    return null;
  }
  return (
    <FormHelperText>
      <HelperText>
        <HelperTextItem id={id} variant="error">
          {t(message)}
        </HelperTextItem>
      </HelperText>
    </FormHelperText>
  );
};

export const FieldNote = ({ children }: { children: string }) => (
  <FormHelperText>
    <HelperText>
      <HelperTextItem>{children}</HelperTextItem>
    </HelperText>
  </FormHelperText>
);

/** A FormGroup's labelHelp: PatternFly's focusable help button with a popover. */
export const FieldHelp = ({ field, children }: { field: string; children: string }) => {
  const { t } = useTranslation(process.env.I18N_NAMESPACE);

  return (
    <Popover bodyContent={children}>
      <FormGroupLabelHelp aria-label={t('More info for {{field}} field', { field })} />
    </Popover>
  );
};
