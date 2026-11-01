// Free load test with k6 (https://k6.io): ramps up to 20 virtual users against the public pages.
// Run:  k6 run -e TARGET=https://<your-app-url> docs/loadtest/k6-health.js
import http from "k6/http";
import { check, sleep } from "k6";

export const options = {
  stages: [
    { duration: "30s", target: 5 },
    { duration: "1m", target: 20 },
    { duration: "30s", target: 0 },
  ],
  thresholds: { http_req_failed: ["rate<0.01"], http_req_duration: ["p(95)<2000"] },
};

export default function () {
  const base = __ENV.TARGET;
  check(http.get(`${base}/health`), { "health 200": (r) => r.status === 200 });
  check(http.get(`${base}/`), { "home 200": (r) => r.status === 200 });
  check(http.get(`${base}/api/me`), { "api protected (401)": (r) => r.status === 401 });
  sleep(1);
}
