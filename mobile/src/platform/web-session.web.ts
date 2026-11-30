/** The website keeps its sign-in in an HttpOnly cookie, which page scripts cannot read, when the API is on the same
 * address as the page (the published site). A site talking to an API elsewhere (development) uses a bearer token. */
export const cookieSessionFor = (apiOrigin:string) => { try { return apiOrigin === window.location.origin; } catch { return false; } };
