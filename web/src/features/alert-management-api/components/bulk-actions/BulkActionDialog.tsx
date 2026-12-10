import {
  Alert,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  Stack,
  StackItem,
} from '@patternfly/react-core';
import type { AlertProps, ModalProps } from '@patternfly/react-core';
import { t_global_spacer_md } from '@patternfly/react-tokens';
import { useId } from 'react';
import type { ReactNode } from 'react';

type BulkActionDialogProps = {
  isOpen: boolean;
  onClose: NonNullable<ModalProps['onClose']>;
  title: string;
  description?: string;
  body?: ReactNode;
  items?: ReactNode;
  actions: ReactNode;
  alert?: {
    variant: NonNullable<AlertProps['variant']>;
    title: string;
    description?: ReactNode;
  };
};

function scrollFeedbackIntoView(region: HTMLDivElement | null) {
  region?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

export function BulkActionDialog({
  isOpen,
  onClose,
  title,
  description,
  body,
  items,
  actions,
  alert,
}: BulkActionDialogProps) {
  const titleId = useId();
  const descriptionId = useId();

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      variant="large"
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
    >
      <ModalHeader
        title={title}
        labelId={titleId}
        description={description}
        descriptorId={descriptionId}
      />
      <ModalBody>
        <div
          aria-live="polite"
          aria-atomic="true"
          ref={isOpen && alert ? scrollFeedbackIntoView : undefined}
        >
          {alert && (
            <Alert
              isInline
              variant={alert.variant}
              title={alert.title}
              component="h2"
              style={{ marginBlockEnd: t_global_spacer_md.var }}
            >
              {alert.description}
            </Alert>
          )}
        </div>
        <Stack hasGutter>
          {body && <StackItem>{body}</StackItem>}
          {items && <StackItem>{items}</StackItem>}
        </Stack>
      </ModalBody>
      <ModalFooter>{actions}</ModalFooter>
    </Modal>
  );
}
