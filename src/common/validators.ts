import { registerDecorator, ValidationOptions } from 'class-validator';
import { Transform } from 'class-transformer';

const isRealDate = (value: unknown): boolean => {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

/** A real calendar date as YYYY-MM-DD. A full ISO timestamp is accepted and cut to its date. */
export function IsCalendarDate(options?: ValidationOptions): PropertyDecorator {
  return (target, property) => {
    Transform(({ value }) => (typeof value === 'string' ? value.trim().slice(0, 10) : value))(target, property as string);
    registerDecorator({
      name: 'isCalendarDate',
      target: target.constructor,
      propertyName: property as string,
      options,
      validator: {
        validate: isRealDate,
        defaultMessage: (args) => `${args?.property} must be a valid date in the form YYYY-MM-DD`,
      },
    });
  };
}

const INLINE_IMAGE = /^data:image\/(png|jpe?g|webp|gif|heic|heif);base64,[A-Za-z0-9+/=\s]+$/i;
const INLINE_PDF = /^data:application\/pdf;base64,[A-Za-z0-9+/=\s]+$/i;
const WEB_URL = /^https?:\/\/[^\s<>"']+$/i;

/**
 * An uploaded file as a data URL, or a web link. Refuses `file://` paths, which only exist on the
 * sender's phone, and `javascript:` or HTML payloads, which could run when someone opens them.
 */
export function IsMediaSource(kinds: { pdf?: boolean } = {}, options?: ValidationOptions): PropertyDecorator {
  return (target, property) => {
    registerDecorator({
      name: 'isMediaSource',
      target: target.constructor,
      propertyName: property as string,
      options,
      validator: {
        validate: (value: unknown) =>
          typeof value === 'string' &&
          (value.trim() === '' || WEB_URL.test(value) || INLINE_IMAGE.test(value) || (Boolean(kinds.pdf) && INLINE_PDF.test(value))),
        defaultMessage: (args) => `${args?.property} must be an uploaded image${kinds.pdf ? ' or PDF' : ''} or a web link`,
      },
    });
  };
}
