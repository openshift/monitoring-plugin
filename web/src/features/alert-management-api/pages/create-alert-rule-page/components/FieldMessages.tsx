import {
  FormGroupLabelHelp,
  FormHelperText,
  HelperText,
  HelperTextItem,
  Popover,
} from '@patternfly/react-core';
import { useTranslation } from 'react-i18next';

export const FieldError = ({ message, id }: { message: string | null; id?: string }) => {
  if (message === null) {
    return null;
  }
  return (
    <FormHelperText>
      <HelperText>
        <HelperTextItem id={id} variant="error">
          {message}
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
