const headers = {
  "Content-Type": "text/plain; charset=utf-8",
  "Cache-Control": "no-store"
};

const disabledResponse = () =>
  new Response("This site is no longer available.", {
    status: 410,
    headers
  });

export const onRequest = async () => disabledResponse();
