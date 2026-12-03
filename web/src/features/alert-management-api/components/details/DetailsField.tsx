import {
  DescriptionListDescription,
  DescriptionListGroup,
  DescriptionListTerm,
  Flex,
  FlexItem,
  Tooltip,
} from '@patternfly/react-core';
import { QuestionCircleIcon } from '@patternfly/react-icons';
import type { ReactNode } from 'react';

type DetailsFieldProps = {
  name: string;
  description: ReactNode;
  helpText?: string;
};

export function DetailsField({ name, description, helpText }: DetailsFieldProps) {
  return (
    <DescriptionListGroup>
      <DescriptionListTerm>
        {helpText ? (
          <Flex alignItems={{ default: 'alignItemsCenter' }} gap={{ default: 'gapSm' }}>
            <FlexItem>{name}</FlexItem>
            <FlexItem>
              <Tooltip content={helpText}>
                <QuestionCircleIcon
                  aria-label={helpText}
                  style={{ color: 'var(--pf-t--global--icon--color--subtle)' }}
                />
              </Tooltip>
            </FlexItem>
          </Flex>
        ) : (
          name
        )}
      </DescriptionListTerm>
      <DescriptionListDescription>{description}</DescriptionListDescription>
    </DescriptionListGroup>
  );
}
