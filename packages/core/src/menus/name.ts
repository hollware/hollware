import * as z from 'zod'
import { NAME } from '../config/constants.ts'

export const menuName = z
  .string()
  .regex(NAME)
  .describe('The name of a menu, such as main: lowercase letters, digits and hyphens.')
