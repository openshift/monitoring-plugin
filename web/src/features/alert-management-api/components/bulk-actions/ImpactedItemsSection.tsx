import { Card, CardBody, CardTitle, List, ListItem } from '@patternfly/react-core';
import { Children, useId } from 'react';
import type { ReactElement } from 'react';

type ImpactedItemsSectionProps<T> = {
  title: string;
  items: readonly T[];
  renderItem: (item: T) => ReactElement;
};

export function ImpactedItemsSection<T>({
  title,
  items,
  renderItem,
}: ImpactedItemsSectionProps<T>) {
  const titleId = useId();

  if (items.length === 0) {
    return null;
  }

  return (
    <Card component="section" aria-labelledby={titleId}>
      <CardTitle component="h2" id={titleId}>
        {title}
      </CardTitle>
      <CardBody>
        <List isPlain role="list">
          {Children.map(items.map(renderItem), (item) => (
            <ListItem>{item}</ListItem>
          ))}
        </List>
      </CardBody>
    </Card>
  );
}
