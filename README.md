# llm-fleet-monitor: MoE honeycomb dashboard for local LLM fleets

![Java](https://img.shields.io/badge/Java-25-blue)
![Spring Boot](https://img.shields.io/badge/Spring%20Boot-4.2.1.1-6DB33F)
![Compose HTML](https://img.shields.io/badge/Compose%20HTML-Kotlin-7F52FF)
![Cloud Foundry](https://img.shields.io/badge/Cloud%20Foundry-Java%20Buildpack-2c80e8)
![SLSA](https://img.shields.io/badge/SLSA-Build%20Level%203-brightgreen)
![License](https://img.shields.io/badge/License-Apache%202.0-blue)

**The short version:** llm-fleet-monitor is a Java 25 and Spring Boot dashboard for local LLM fleets. It shows one live card per engine with a MoE honeycomb map, engine status, active streams, and per-stream context meters. The page shell uses Spring Compose HTML, the app runs on Cloud Foundry, and releases use SLSA Build Level 3 provenance.

![Screenshot of the llm-fleet-monitor local LLM fleet dashboard showing six model cards with MoE honeycomb maps and per-stream context meters](docs/social-preview.png)

*Figure 1. The llm-fleet-monitor fleet wall: six model cards with MoE honeycomb maps, active streams, and context meters.*

![Animated capture of the fleet wall during a 32-stream decode sweep: honeycomb maps fire and context meters climb across all six cards](docs/fleet-activity.gif)

*Figure 2. Sixteen seconds of live fleet activity while six engines decode at concurrency 32.*

## At a glance

| Detail | Value |
| --- | --- |
| Live dashboard | [llm-fleet-monitor.dashaun.cloud](https://llm-fleet-monitor.dashaun.cloud) |
| Source | [dashaun-cloud/llm-fleet-monitor](https://github.com/dashaun-cloud/llm-fleet-monitor) |
| Build story | [Building llm-fleet-monitor](docs/blog-post.md) |
| UI | Spring Compose HTML (Kotlin), Spring Boot 4.2.1.1, Java 25 |
| Deployment | Cloud Foundry, Java buildpack, cflinuxfs4, SLSA Build Level 3 |
| License | Apache 2.0; GRiM llm-monitor MIT notice in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) |

## Contents

- [What is llm-fleet-monitor?](#what-is-llm-fleet-monitor)
- [How do I run llm-fleet-monitor locally?](#how-do-i-run-llm-fleet-monitor-locally)
- [How does llm-fleet-monitor work?](#how-does-llm-fleet-monitor-work)
- [What does each card show?](#what-does-each-card-show)
- [Supported engines](#supported-engines)
- [How do I configure llm-fleet-monitor on Cloud Foundry?](#how-do-i-configure-llm-fleet-monitor-on-cloud-foundry)
- [How do releases and SLSA Build Level 3 provenance work?](#how-do-releases-and-slsa-build-level-3-provenance-work)
- [How is the project organized?](#how-is-the-project-organized)
- [Frequently asked questions](#frequently-asked-questions)
- [Inspired by GRiM llm-monitor](#inspired-by-grim-llm-monitor)
- [Links](#links)

## What is llm-fleet-monitor?

llm-fleet-monitor is a single dashboard for every local LLM engine in a fleet. Each configured engine gets one live card with its model state, decode and prefill speed, queue depth, MoE honeycomb activity map, active stream count, and context meters for every stream the engine exposes. Read the build story in [docs/blog-post.md](docs/blog-post.md).

It is the Java 25 and Spring Boot port of the GRiM `llm-monitor` idea, narrowed to the fleet view:

- MoE honeycomb activity map per model.
- Live context usage and per-stream context fills under each model.
- Compact engine status and speed header on every card.
- One `/api/state` JSON endpoint for the browser poll loop.
- No charts, logs, SQLite history, or settings screen. Metrics history lives in the LGTM stack and Grafana.

## How do I run llm-fleet-monitor locally?

Requires Java 25 and the committed Maven wrapper.

```sh
cp config.example.json config.json
./mvnw spring-boot:run
```

Or package and run the executable JAR:

```sh
./mvnw clean verify
java -jar target/llm-fleet-monitor.jar --no-browser
```

The app binds an ephemeral port by default. Startup prints the URL, and `--port` or `listen_port` in `config.json` sets a fixed port. The default browser opens automatically on a desktop unless `--no-browser` or `open_browser: false` is set.

Local configuration lives in the gitignored `config.json`:

```json
{
  "listen_port": 0,
  "poll_interval_s": 0.25,
  "ui_refresh_ms": 250,
  "engines": [
    {"name": "kintsugi-basalt", "type": "basalt", "url": "http://kintsugi:8000"},
    {"name": "zephyrus-basalt", "type": "basalt", "url": "http://zephyrus:8000", "api_key": "sk-REPLACE"},
    {"name": "amd-halo-vllm", "type": "vllm", "url": "http://amd-halo:8000"},
    {"name": "spark-deepseek", "type": "tensorfold", "url": "http://spark-dc25:8888"},
    {"name": "spark-mistral", "type": "basalt", "url": "http://spark-b7da:8000", "api_key": "sk-spark-b7da-REPLACE"},
    {"name": "spark-inkling", "type": "basalt", "url": "http://spark-367c:8000", "api_key": "sk-spark-367c-REPLACE"}
  ],
  "ui": {
    "reduce_motion": false,
    "hex_idle_prefill": "fadedrip"
  }
}
```

CLI flags: `--config <path>`, `--port <n>`, `--host <address>`, `--once`, `--no-browser`.
`--once` prints one `/api/state` snapshot and exits.

## How does llm-fleet-monitor work?

Spring Boot runs one virtual polling thread per engine and collects each engine into a normalized `EngineState`. `Display.buildDisplay` turns that state into each card's display map, including `experts_map`, `streams`, `streams_exposed`, `active_streams`, and `streams_note`. The browser polls `/api/state` and renders all cards from that single response.

The Compose HTML page shell renders the document in Kotlin under `cloud.dashaun.llmfleet.ui`. The Java backend and adapters stay in Java under `cloud.dashaun.llmfleet`. Static JavaScript and CSS in `src/main/resources/static/web` drive the card updates, the honeycomb canvas, and the context meters.

## What does each card show?

Each engine card contains:

- A status row with the current state: `generating`, `thinking`, `idle`, `busy`, or `offline`.
- Model name and engine name.
- Decode speed, prefill speed, queued requests, and active streams.
- The MoE honeycomb map driven by the engine's `experts_map` telemetry. When a model goes idle, its map fades slowly to black over 30 seconds, then random hex drips fall from the top of the map to the bottom.
- A Contexts section:
  - One row per stream when the engine exposes slots (Basalt, Strata, llama.cpp).
  - An active stream count plus aggregate KV meter for vLLM and Tensorfold.
  - A note when per-stream context is not exposed by the engine.

## Supported engines

| Engine type | Endpoints used | Stream context support |
| --- | --- | --- |
| `basalt`, `strata` | JSON `/metrics`, `/health`, `/slots` (optional Bearer `api_key`) | One row per slot with `ctx_used / n_ctx` |
| `llamacpp` | `/health`, `/props`, `/slots` | One row per slot with slot prompt and decode tokens |
| `vllm` | Prometheus `/metrics`, `/v1/models`, `/health` (optional Bearer `api_key`) | Active count and aggregate KV usage |
| `tensorfold` | Prometheus `/metrics`, `/health`, `/v1/models` | Active count and aggregate KV usage |
| `ollama` | `/api/tags`, `/api/ps`, `/api/version` | Context cap only; streams and used tokens are not exposed |
| `seppia` | Prometheus `/metrics`, `/health`, `/v1/models` | Active count and context cap |
| `auto` | Probes the URL and picks Basalt, Strata, llama.cpp, or Seppia | Depends on the detected engine |

## How do I configure llm-fleet-monitor on Cloud Foundry?

The app honors Cloud Foundry conventions:

- `PORT`: injected by Cloud Foundry; used when `--port` and an explicit port are absent.
- `LLM_FLEET_CONFIG`: full config JSON supplied as an environment variable, with `${ENV_VAR}` placeholders resolved at startup.
- `open_browser` is disabled automatically when `PORT` or `VCAP_APPLICATION` is present.
- Actuator health endpoints are exposed at `/actuator/health` and `/actuator/health/readiness`.

The tracked [manifest.yml](manifest.yml) pushes the release JAR on `cflinuxfs4` with the Java 25 buildpack:

```sh
cf set-env llm-fleet-monitor ZEPHYRUS_BASALT_API_KEY 'sk-...'
cf set-env llm-fleet-monitor LLM_FLEET_CONFIG '{"engines":[{"name":"kintsugi-basalt","type":"basalt","url":"http://100.105.149.44:8000"},{"name":"zephyrus-basalt","type":"basalt","url":"http://100.109.136.66:8000","api_key":"${ZEPHYRUS_BASALT_API_KEY}"},{"name":"amd-halo-vllm","type":"vllm","url":"http://100.85.204.49:8000"},{"name":"spark-deepseek","type":"tensorfold","url":"http://100.91.161.110:8888"},{"name":"spark-mistral","type":"basalt","url":"http://100.87.241.126:8000","api_key":"${SPARK_B7DA_BASALT_API_KEY}"},{"name":"spark-inkling","type":"basalt","url":"http://100.90.255.99:8000","api_key":"${SPARK_367C_BASALT_API_KEY}"}],"ui":{"reduce_motion":false,"hex_idle_prefill":"fadedrip"}}'
cf restage llm-fleet-monitor
```

Keep secrets out of the repository. Engine URLs and the Zephyrus API key belong in Cloud Foundry environment variables set with `cf set-env`; values set there survive later pushes. The app starts with an empty fleet when no config exists, so the dashboard comes up even before the environment is populated.

The manifest targets `dashaun-cloud/prod` on tetsube at `llm-fleet-monitor.dashaun.cloud`. The app only reads engine state over HTTP and does not need a database binding.

## How do releases and SLSA Build Level 3 provenance work?

Releases use the shared dashaun-cloud SLSA Build Level 3 workflow, matching `dashaun-cloud-core` and `advisor-cloud`.

- `.github/workflows/test.yml` runs the test suite on pull requests and `main`.
- `.github/workflows/release.yml` delegates to `dashaun-cloud/.github/.github/workflows/slsa-maven-release.yml@v1.7` on a `v*` tag. The build runs on isolated GitHub-hosted runners, signs provenance and CycloneDX SBOM attestations with Sigstore, publishes the executable JAR privately to tetsube Nexus `maven-releases`, publishes only the SBOM, provenance bundle, VEX files, and checksums to the public GitHub Release, and submits the SBOM to OWASP Dependency-Track.
- `.github/workflows/deploy.yml` delegates to `dashaun-cloud/.github/.github/workflows/cf-deploy-verified.yml@v1.10`. It verifies the attested JAR, checks Dependency-Track findings, pushes the rolling deployment with a health check and rollback, and reports the deployment outcome to `dashaun-cloud-core`.

The version comes from git tags through the committed `maven-git-versioning-extension` configuration in `.mvn/`.

Verify a release before deploying:

```sh
scripts/verify-provenance.sh v0.1.0
scripts/verify-provenance.sh ~/Downloads/llm-fleet-monitor-0.1.0.jar
```

The executable JAR embeds the CycloneDX SBOM at `META-INF/sbom/application.cdx.json`; a running app serves it at `GET /actuator/sbom/application`.

## How is the project organized?

- `src/main/java/cloud/dashaun/llmfleet`: Spring Boot backend, engine adapters, display normalization, and the `/api/state` controller.
- `src/main/kotlin/cloud/dashaun/llmfleet/ui`: Compose HTML page shell (`DashboardPage.kt`).
- `src/main/resources/static/web`: `fleet.js`, `expert_map.js`, and `styles.css` for the fleet cards, MoE honeycomb, and context meters.
- `src/test/java/cloud/dashaun/llmfleet`: adapter, config, display, and Spring MVC tests.
- `manifest.yml`: Cloud Foundry manifest for tetsube `dashaun-cloud/prod`.
- `.github/workflows`: test, SLSA release, and verified Cloud Foundry deploy workflows.
- `scripts/verify-provenance.sh`: independent attestation verification helper.
- `docs/blog-post.md`: first-pass build story covering the port, the mods, and the final version.
- `docs/social-preview.png`: 1920x1080 dashboard preview used in the README and as the repository social preview image. GitHub has no API for the social preview setting, so upload this file once under Settings > Social preview.
- `docs/fleet-activity.gif`: 1280x720 animated capture of the fleet wall, shown as Figure 2 in the README.

Maven builds resolve `google-maven` and `jetbrains-compose-dev` repositories directly for local development, and through proxy repositories of the same names in the tetsube Nexus `maven-public` group in CI. The `spring-compose-html-webmvc:0.1.0` artifact is hosted in tetsube Nexus `maven-releases`.

## Frequently asked questions

### What is llm-fleet-monitor?

llm-fleet-monitor is a Java 25 and Spring Boot dashboard for a local LLM fleet. It renders one live card per engine with a MoE honeycomb map, active streams, and context meters for every stream the engine exposes.

### Does it store metrics history or draw charts?

No. Grafana LGTM stores metrics history and dashboards for the fleet. llm-fleet-monitor keeps only the live fleet view and exposes `/api/state` for the browser poll loop.

### Which engines expose per-stream context?

Basalt, Strata, and llama.cpp expose slots, so the dashboard lists every stream with used and total context tokens. vLLM and Tensorfold expose the active stream count and aggregate KV usage. Ollama exposes only the context cap.

### Can it run on Cloud Foundry?

Yes. The repository includes a Cloud Foundry manifest, honors the `PORT` variable, reads configuration from `LLM_FLEET_CONFIG`, and deploys through the shared verified SLSA workflow.

### Does it show which agent is using each model?

Not yet. The engine APIs do not report caller identity. AgentRouter metrics carry app and agent labels for each model, and those labels can support a later feature.

### What technologies does llm-fleet-monitor use?

It uses Java 25, Spring Boot 4.2.1.1, Maven, Kotlin 2.4.21, Spring Compose HTML, plain JavaScript and CSS for the browser visuals, and Cloud Foundry for deployment.

## Inspired by GRiM llm-monitor

This project exists because of the original [GRiM llm-monitor](http://grim.futile.net:3000/GRiM/llm-monitor) Python dashboard, written by subaru4wd. Its live engine polling model, normalized engine adapters, layout ideas, and MoE expert map inspired and formed the base for this Java and Spring Boot port. The original repository remains the reference implementation; this project narrows the UI to the fleet honeycomb and context stream views.

The original GRiM `llm-monitor` is distributed under the MIT License. Its copyright and permission notice are preserved in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), together with attribution for the Basalt expert map behavior adapted into `expert_map.js`.

## Links

- [Live dashboard](https://llm-fleet-monitor.dashaun.cloud)
- [Build story blog post](docs/blog-post.md)
- [Fullstack rendering with Spring and Compose HTML](https://spring.io/blog/2026/12/08/fullstack-rendering-with-spring-and-compose-html)
- [Original GRiM llm-monitor](http://grim.futile.net:3000/GRiM/llm-monitor)
- [AI Infrastructure on dashaun.cloud](https://dashaun.cloud/environments/ai-infrastructure.html)
- [Source repository](https://github.com/dashaun-cloud/llm-fleet-monitor)

## License

[Apache License 2.0](LICENSE). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for the MIT-licensed GRiM `llm-monitor` notice and other attributions.
