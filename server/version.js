/**
 * The application's version.
 *
 * It lives here and not in package.json because `server/` is one of the
 * folders the container reads mounted from the project, while package.json
 * stays with the one the image carried inside: that is why the app used to
 * announce forever the version of the day it was built, however many restarts
 * it was given.
 *
 * When bumping it, package.json has to be touched too — a test checks that the
 * two match, so it cannot be forgotten silently.
 */
export const APP_VERSION = '1.195.2';
