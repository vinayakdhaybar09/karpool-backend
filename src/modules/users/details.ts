import { z } from 'zod';

export const SKILLS = [
  'Design',
  'Engineering',
  'Finance',
  'Marketing',
  'Sales',
  'Product',
  'Data',
  'Operations',
  'Human resources',
  'Teaching',
] as const;

export const INTERESTS = [
  'Music',
  'Baseball',
  'Football',
  'Movies',
  'Books',
  'Travel',
  'Cooking',
  'Fitness',
  'Technology',
  'Photography',
] as const;

// prettier-ignore
const US_STATES = [
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA',
  'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM',
  'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA',
  'WV', 'WI', 'WY',
] as const;

export const vehicleSchema = z.object({
  type: z.enum(['car', 'bike']).optional(),
  model: z.string().trim().min(2, 'Enter the make and model.').max(40),
  plate: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9 -]{2,8}$/, 'Enter the number on your license plate.'),
  state: z
    .string()
    .trim()
    .toUpperCase()
    .pipe(z.enum(US_STATES, 'Enter the state on your plate, like CA.')),
  fuel: z.enum(['gas', 'diesel', 'hybrid', 'electric'], 'Choose what it runs on.'),
  color: z.enum(
    ['white', 'gray', 'silver', 'black', 'blue', 'red', 'brown', 'green', 'yellow', 'other'],
    'Choose a color.',
  ),
  insuranceUntil: z.union([z.iso.date(), z.literal('')]).optional(),
  photoUri: z.string().max(2000).optional().describe('The address given by POST /uploads'),
});

export const contactSchema = z.object({
  name: z.string().trim().min(2, 'Enter their name.').max(60),
  relationship: z.enum(['parent', 'partner', 'sibling', 'friend', 'colleague', 'other']).optional(),
  phone: z.string().regex(/^\+1[2-9]\d{2}[2-9]\d{6}$/, 'Enter a 10-digit US phone number.'),
});

/** 18 years before today, as YYYY-MM-DD. */
export function latestBirthDate(today: Date): string {
  const date = new Date(today);
  date.setUTCFullYear(date.getUTCFullYear() - 18);
  return date.toISOString().slice(0, 10);
}

export const detailsSchema = z
  .object({
    designation: z.string().trim().max(60),
    skills: z.array(z.enum(SKILLS, 'Choose skills from the list.')).max(5),
    interests: z.array(z.enum(INTERESTS, 'Choose interests from the list.')).max(3),
    birthDate: z.union([z.iso.date(), z.literal('')], 'Enter a real date.'),
    linkedin: z.string().trim().max(200),
    showPhone: z.boolean(),
    vehicles: z.object({ car: vehicleSchema.nullable(), bike: vehicleSchema.nullable() }),
    emergencyContact: contactSchema.nullable(),
  })
  .openapi('Details');

export const detailsPatchSchema = detailsSchema.partial();
export type Details = z.infer<typeof detailsSchema>;
export type DetailsPatch = z.infer<typeof detailsPatchSchema>;
