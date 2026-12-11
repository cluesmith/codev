/**
 * The shellper entry script's file name, shared by the shellper reader
 * (`shellper-cmdline.ts`) and the POSIX census, which reads the program only
 * for lines that name it (#2201). Leaf module (no imports).
 */

/** The file name of the shellper entry script, the argument a shellper's runtime runs. */
export const SHELLPER_SCRIPT_NAME = 'shellper-main.js';
