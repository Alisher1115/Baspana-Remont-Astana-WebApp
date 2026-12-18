// Неизвестный путь интерфейса.
import { mount } from '../dom.js';
import { t } from '../i18n/index.js';
import { notFoundBlock } from '../ui/states.js';
import { setTitle, redrawOnLangChange } from './common.js';

export function notFoundView(ctx) {
  const draw = () => {
    setTitle(t('notFound.title'));
    mount(ctx.root, notFoundBlock());
  };
  redrawOnLangChange(ctx, draw);
  draw();
}
