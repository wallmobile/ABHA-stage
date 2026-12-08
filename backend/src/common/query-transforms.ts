import { Transform } from 'class-transformer';

/** Query strings arrive as text; turn 'true' / 'false' into booleans and leave anything else for validation. */
export const QueryBoolean = () =>
  Transform(({ value }) => (value === 'true' ? true : value === 'false' ? false : value));
