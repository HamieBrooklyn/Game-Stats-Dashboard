// The person's browser while signing in: follows the redirects, keeping cookies, until it's handed the page at the end
let address = process.argv[2], cookie = '';
for (let step = 0; address && step < 8; step++) {
  const answer = await fetch(address, { redirect: 'manual', headers: cookie ? { cookie } : {} });
  for (const line of answer.headers.getSetCookie()) cookie = line.split(';')[0];
  const next = answer.headers.get('location');
  address = next && new URL(next, address).href;
}
