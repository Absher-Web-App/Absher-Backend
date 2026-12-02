<p align="center">
  <a href="http://nestjs.com/" target="blank"><img src="https://nestjs.com/img/logo-small.svg" width="120" alt="Nest Logo" /></a>
</p>

[circleci-image]: https://img.shields.io/circleci/build/github/nestjs/nest/master?token=abc123def456
[circleci-url]: https://circleci.com/gh/nestjs/nest

  <p align="center">A progressive <a href="http://nodejs.org" target="_blank">Node.js</a> framework for building efficient and scalable server-side applications.</p>
    <p align="center">
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/v/@nestjs/core.svg" alt="NPM Version" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/l/@nestjs/core.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/dm/@nestjs/common.svg" alt="NPM Downloads" /></a>
<a href="https://circleci.com/gh/nestjs/nest" target="_blank"><img src="https://img.shields.io/circleci/build/github/nestjs/nest/master" alt="CircleCI" /></a>
<a href="https://discord.gg/G7Qnnhy" target="_blank"><img src="https://img.shields.io/badge/discord-online-brightgreen.svg" alt="Discord"/></a>
<a href="https://opencollective.com/nest#backer" target="_blank"><img src="https://opencollective.com/nest/backers/badge.svg" alt="Backers on Open Collective" /></a>
<a href="https://opencollective.com/nest#sponsor" target="_blank"><img src="https://opencollective.com/nest/sponsors/badge.svg" alt="Sponsors on Open Collective" /></a>
  <a href="https://paypal.me/kamilmysliwiec" target="_blank"><img src="https://img.shields.io/badge/Donate-PayPal-ff3f59.svg" alt="Donate us"/></a>
    <a href="https://opencollective.com/nest#sponsor"  target="_blank"><img src="https://img.shields.io/badge/Support%20us-Open%20Collective-41B883.svg" alt="Support us"></a>
  <a href="https://twitter.com/nestframework" target="_blank"><img src="https://img.shields.io/twitter/follow/nestframework.svg?style=social&label=Follow" alt="Follow us on Twitter"></a>
</p>
  <!--[![Backers on Open Collective](https://opencollective.com/nest/backers/badge.svg)](https://opencollective.com/nest#backer)
  [![Sponsors on Open Collective](https://opencollective.com/nest/sponsors/badge.svg)](https://opencollective.com/nest#sponsor)-->

## Description

[Nest](https://github.com/nestjs/nest) framework TypeScript starter repository.

## Project setup

### Run the full stack with Docker

Start Docker Desktop and keep the `Absher` frontend checkout next to this backend checkout. Set `FRONTEND_DIR` in your local `.env` if the frontend is in another location.

Copy `.env.example` to `.env` for a new checkout and replace `JWT_SECRET` and `INTERNAL_API_KEY` with different random values of at least 32 characters. From this folder, run:

```powershell
docker compose -f docker-compose.yml -f compose.fullstack.yml up -d --build --wait
```

On a new local database, load the demo accounts and service categories once:

```powershell
docker compose exec core node dist-cli/core/apps/core/src/database/seed.js
```

| App | Local URL |
| --- | --- |
| Client and Provider | http://localhost:5173 |
| Admin dashboard | http://localhost:3000 |
| API documentation | http://localhost:8080/docs |
| Mailpit inbox | http://localhost:8025 |

If a host port is occupied, set `WEB_PORT`, `DASHBOARD_PORT`, or `GATEWAY_PORT` in `.env` to an available port. Both frontend containers reach the gateway on Docker's internal network.

The demo password is `AbsherDemo123!`. Sign in as `client@absher.sa`, `provider.verified@absher.sa`, `provider.pending@absher.sa`, or `admin@absher.sa`.

For the backend alone, run `docker compose up -d --build --wait`. To stop the full stack and keep its Docker volumes, run `docker compose -f docker-compose.yml -f compose.fullstack.yml down`.

### Install the backend dependencies on the host

```bash
$ npm install
```

## Compile and run the project

```bash
# development
$ npm run start

# watch mode
$ npm run start:dev

# production mode
$ npm run start:prod
```

## Database migrations

Run each service's migrations once before starting that service against its database. Set the database URLs in the environment or in `.env` as shown in `.env.example`:

```bash
npm run migration:run:core
npm run migration:run:notifications
```

The core migration creates the notification outbox used for reliable departure events. The notifications migration creates the inbox table in its separate database. Deployments need to run both migrations before starting the updated services.

The current Docker runtime image contains the compiled core migration but not the notifications migration. Until the image build is updated, run the notifications migration from the repository against the target database as shown above; Compose does not run migrations automatically.

## Run tests

```bash
# unit tests
$ npm run test

# test coverage
$ npm run test:cov
```

The core and notifications E2E tests use dedicated local services by default; they do not inherit the application's database, Redis, or SMTP connection values from `.env`. Start PostgreSQL on `127.0.0.1:15432` with user `postgres`, password `be2_local_test`, and two empty databases named `absher_be2_test` and `absher_be2_notifications_test`. Start Redis on `127.0.0.1:16379` and Mailpit on SMTP port `11025` and HTTP port `18025`. These must be disposable test services, not shared development or production instances.

Run migrations against the two test databases, then run the suites:

```bash
DATABASE_URL=postgresql://postgres:be2_local_test@127.0.0.1:15432/absher_be2_test npm run migration:run:core
NOTIFICATIONS_DATABASE_URL=postgresql://postgres:be2_local_test@127.0.0.1:15432/absher_be2_notifications_test npm run migration:run:notifications
npm run test:e2e -- apps/core/test/app.e2e-spec.ts apps/notifications/test/app.e2e-spec.ts
```

To use different isolated services, set `TEST_DATABASE_URL`, `TEST_NOTIFICATIONS_DATABASE_URL`, `TEST_REDIS_URL`, `TEST_SMTP_HOST`, `TEST_SMTP_PORT`, and `TEST_MAILPIT_URL` before running the tests. The Mailpit HTTP address must correspond to the configured SMTP server.

## PR #4 integration and review gates

Auth persistence belongs to UsersService and ProvidersService; provider signup shares one transaction manager across both. Refresh rotation and expired-session cleanup remain conditional on the old hash and database-time expiry. The exported `PostResponseDto` type remains available as an alias of `PostResponse`, preserving the frozen helper contract.

This refactor does not close the following review findings:

- **BE-1 integration:** Core E2E overrides CategoriesService. Post timing/pin validation tests do not prove that deployed post creation works. The real lookup must land and pass a test without that override.
- **BE-2 fixes completed:** Late replay/lost-rotation responses no longer clear the winning refresh cookie; confirmed expired hashes and cookies are still cleared before `401`. Small scientific-notation prices and impossible cursor dates now return `400`, with regression coverage.
- **BE-2/BE-3 gateway follow-up:** Verify trusted-proxy handling and per-client throttling through Nginx before release. Do not change teammate-owned gateway files as part of this refactor.

Run repository-wide formatting and report baseline failures separately. Changed-file formatting must pass without reformatting unrelated or teammate-owned files. Deferrals do not waive release checks.

## Deployment

When you're ready to deploy your NestJS application to production, there are some key steps you can take to ensure it runs as efficiently as possible. Check out the [deployment documentation](https://docs.nestjs.com/deployment) for more information.

If you are looking for a cloud-based platform to deploy your NestJS application, check out [Mau](https://mau.nestjs.com), our official platform for deploying NestJS applications on AWS. Mau makes deployment straightforward and fast, requiring just a few simple steps:

```bash
$ npm install -g @nestjs/mau
$ mau deploy
```

With Mau, you can deploy your application in just a few clicks, allowing you to focus on building features rather than managing infrastructure.

## Observability

In production applications, observability is essential for understanding how your system behaves, detecting issues early, and maintaining reliable performance.

[NestJS Observe](https://observe.nestjs.com) automatically instruments your NestJS application, giving you deep visibility into your system with minimal setup:

- **Distributed tracing:** Follow requests across services and understand how they flow through your system.
- **Waterfall analysis:** Visualize request execution and identify slow operations, bottlenecks, and unexpected delays.
- **Performance analysis:** Analyze application performance in real time and quickly pinpoint areas that need optimization.
- **Metrics:** Track key application and infrastructure metrics to understand system health and performance trends.
- **Logging:** Centralize and correlate logs with traces and other telemetry to make debugging easier.
- **Error tracking:** Detect errors quickly and investigate their root causes with the surrounding context.
- **SLA monitoring:** Track service-level objectives and identify when your application is approaching or exceeding defined thresholds.
- **Alarms and alerts:** Set up alerts for critical errors, performance degradation, SLA violations, and other anomalies so your team can react quickly.

## Resources

Check out a few resources that may come in handy when working with NestJS:

- Visit the [NestJS Documentation](https://docs.nestjs.com) to learn more about the framework.
- For questions and support, please visit our [Discord channel](https://discord.gg/G7Qnnhy).
- To dive deeper and get more hands-on experience, check out our official video [courses](https://courses.nestjs.com/).
- Deploy your application to AWS with the help of [NestJS Mau](https://mau.nestjs.com) in just a few clicks.
- Auto-instrument your application with [NestJS Observer](https://observer.nestjs.com). Distributed tracing, metrics, and logging made easy. Error tracking and performance monitoring for your NestJS applications.
- Visualize your application graph and interact with the NestJS application in real-time using [NestJS Devtools](https://devtools.nestjs.com).
- Need help with your project (part-time to full-time)? Check out our official [enterprise support](https://enterprise.nestjs.com).
- To stay in the loop and get updates, follow us on [X](https://x.com/nestframework) and [LinkedIn](https://linkedin.com/company/nestjs).
- Looking for a job, or have a job to offer? Check out our official [Jobs board](https://jobs.nestjs.com).

## Support

Nest is an MIT-licensed open source project. It can grow thanks to the sponsors and support by the amazing backers. If you'd like to join them, please [read more here](https://docs.nestjs.com/support).

## Stay in touch

- Author - [Kamil Myśliwiec](https://twitter.com/kammysliwiec)
- Website - [https://nestjs.com](https://nestjs.com/)
- Twitter - [@nestframework](https://twitter.com/nestframework)

## License

Nest is [MIT licensed](https://github.com/nestjs/nest/blob/master/LICENSE).
