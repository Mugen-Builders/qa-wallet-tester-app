//! The inspect route, in the shape the Cartesi rollups node serves it: the request body is the
//! raw inspect payload, the answer carries the reports as hex.

use std::sync::Arc;
use std::sync::atomic::Ordering;

use alloy_primitives::{Address, hex};
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::{HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use sequencer_core::application::Application;
use serde_json::{Value, json};
use tokio::sync::Semaphore;
use tower_http::cors::{AllowOrigin, Any, CorsLayer};

use crate::follow::Shared;

/// The machine's input limit: nothing larger could be an inspect payload.
pub const MAX_PAYLOAD_BYTES: usize = 2 << 20;
/// Requests held (body included) at once; the engine answers them one at a time.
const MAX_IN_FLIGHT: usize = 16;

#[derive(Clone)]
struct AppState {
    shared: Arc<Shared>,
    in_flight: Arc<Semaphore>,
}

/// The web origins whose pages may read the answers (`--cors-origins`).
#[derive(Clone, Debug, PartialEq)]
pub enum CorsOrigins {
    Any,
    List(Vec<HeaderValue>),
}

/// `*`, or a comma separated list of `scheme://host[:port]` origins as a browser sends them.
pub fn parse_cors_origins(text: &str) -> Result<CorsOrigins, String> {
    if text.trim() == "*" {
        return Ok(CorsOrigins::Any);
    }
    let mut origins = Vec::new();
    for origin in text.split(',').map(str::trim) {
        let rest = origin
            .strip_prefix("http://")
            .or_else(|| origin.strip_prefix("https://"))
            .ok_or_else(|| format!("origin {origin:?} must start with http:// or https://"))?;
        // the browser's Origin header has no path, query or user info, and the match is exact
        if rest.is_empty() || !rest.bytes().all(|b| b.is_ascii_alphanumeric() || b"-.:[]".contains(&b)) {
            return Err(format!("origin {origin:?} must be scheme://host[:port] and nothing else"));
        }
        let value = HeaderValue::from_str(origin).map_err(|e| format!("origin {origin:?}: {e}"))?;
        if !origins.contains(&value) {
            origins.push(value);
        }
    }
    Ok(CorsOrigins::List(origins))
}

/// `cors` is None for the plain server: no CORS header is sent and a preflight is a 405.
pub fn router(shared: Arc<Shared>, cors: Option<CorsOrigins>) -> Router {
    let router = Router::new()
        .route("/inspect/{application}", post(inspect))
        .layer(DefaultBodyLimit::max(MAX_PAYLOAD_BYTES))
        .route("/healthz", get(|| async { StatusCode::OK }))
        .route("/readyz", get(readyz))
        .with_state(AppState {
            shared,
            in_flight: Arc::new(Semaphore::new(MAX_IN_FLIGHT)),
        });
    let Some(origins) = cors else { return router };
    // Outermost, so refusals (404, 413, 429, 503) are readable by the page too. No credentials:
    // the answers are public state.
    router.layer(
        CorsLayer::new()
            .allow_origin(match origins {
                CorsOrigins::Any => AllowOrigin::any(),
                CorsOrigins::List(list) => AllowOrigin::list(list),
            })
            .allow_methods([Method::GET, Method::POST])
            .allow_headers(Any)
            .max_age(std::time::Duration::from_secs(3600)),
    )
}

fn error(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({ "error": message }))).into_response()
}

async fn readyz(State(state): State<AppState>) -> StatusCode {
    if state.shared.ready.load(Ordering::SeqCst) {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    }
}

pub fn inspect_response(reports: &[Vec<u8>], processed_input_count: u64) -> Value {
    json!({
        "status": "Accepted",
        "exception_payload": null,
        "reports": reports
            .iter()
            .map(|report| json!({ "payload": hex::encode_prefixed(report) }))
            .collect::<Vec<_>>(),
        "processed_input_count": processed_input_count,
    })
}

async fn inspect(
    State(state): State<AppState>,
    Path(application): Path<String>,
    payload: Bytes,
) -> Response {
    let Ok(_permit) = state.in_flight.clone().try_acquire_owned() else {
        return error(StatusCode::TOO_MANY_REQUESTS, "too many inspects in flight");
    };
    let Some(app) = *state.shared.app.read().unwrap_or_else(|e| e.into_inner()) else {
        return error(StatusCode::SERVICE_UNAVAILABLE, "not synchronised with the sequencer yet");
    };
    if application.parse::<Address>().ok() != Some(app) {
        return error(StatusCode::NOT_FOUND, "unknown application");
    }
    let shared = state.shared.clone();
    let answer = tokio::task::spawn_blocking(move || {
        let mut guard = shared.engine.lock().unwrap_or_else(|e| e.into_inner());
        // ready is only ever set while an engine is present, and cleared before it is dropped
        let engine = guard
            .as_mut()
            .filter(|_| shared.ready.load(Ordering::SeqCst))?;
        let reports = engine.inspect(&payload);
        Some((reports, engine.executed_input_count().get()))
    })
    .await;
    match answer {
        Ok(Some((Ok(reports), count))) => Json(inspect_response(&reports, count)).into_response(),
        Ok(Some((Err(e), _))) => error(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
        Ok(None) => error(StatusCode::SERVICE_UNAVAILABLE, "not synchronised with the sequencer yet"),
        Err(_) => error(StatusCode::INTERNAL_SERVER_ERROR, "inspect failed"),
    }
}
