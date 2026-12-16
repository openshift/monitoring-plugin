import { render } from 'vitest-browser-react';

import { PatternFlyTextField } from '@/features/perses-dashboards/components/adapters/TextField/PatternFlyTextField';

describe('PatternFlyTextField layout', () => {
  it.each([false, true])(
    'aligns inputs with different label lengths (readOnly=%s)',
    async (readOnly) => {
      const screen = await render(
        <div style={{ display: 'flex', alignItems: 'flex-start' }}>
          <PatternFlyTextField label="Job regex" value="prometheus" width="128px" />
          <PatternFlyTextField
            label="Constant (read-only)"
            value="read-only"
            width="128px"
            readOnly={readOnly}
          />
        </div>,
      );

      const editable = screen.getByRole('textbox', { name: 'Job regex' }).element();
      const constant = screen.getByRole('textbox', { name: 'Constant (read-only)' }).element();

      expect(constant.getBoundingClientRect().top).toBe(editable.getBoundingClientRect().top);
      expect(constant.getBoundingClientRect().height).toBe(editable.getBoundingClientRect().height);
    },
  );
});
