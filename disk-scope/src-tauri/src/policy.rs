// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

//! Single source of truth for cleanup protection, scan exclusions, and category rules.
//! Loaded at compile time from shared/policy.json so the Rust engine, Node engine,
//! and TypeScript UI cannot drift apart.
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Policy {
    #[serde(default)]
    pub(crate) protected_trees: Vec<String>,
    #[serde(default)]
    pub(crate) protected_self_dirs: Vec<String>,
    #[serde(default)]
    pub(crate) protected_file_names: Vec<String>,
    #[serde(default)]
    pub(crate) exclude: Vec<String>,
    #[serde(default)]
    pub(crate) category_extensions: HashMap<String, Vec<String>>,
}

static POLICY: OnceLock<Policy> = OnceLock::new();
static EXCLUDE_SET: OnceLock<HashSet<String>> = OnceLock::new();
static USER_EXCLUDED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
static EXT_MAP: OnceLock<HashMap<String, String>> = OnceLock::new();

pub(crate) fn policy() -> &'static Policy {
    POLICY.get_or_init(|| {
        serde_json::from_str(include_str!("../../shared/policy.json"))
            .expect("shared/policy.json must be valid JSON")
    })
}

pub(crate) fn set_user_excluded(names: &[String]) {
    let set = USER_EXCLUDED.get_or_init(|| Mutex::new(HashSet::new()));
    if let Ok(mut g) = set.lock() {
        *g = names.iter().map(|s| s.trim().to_lowercase()).filter(|s| !s.is_empty()).collect();
    }
}

pub(crate) fn is_excluded(lower_name: &str) -> bool {
    let base = EXCLUDE_SET.get_or_init(|| policy().exclude.iter().map(|s| s.to_lowercase()).collect());
    if base.contains(lower_name) { return true }
    USER_EXCLUDED.get_or_init(|| Mutex::new(HashSet::new()))
        .lock().map(|g| g.contains(lower_name)).unwrap_or(false)
}

pub(crate) fn category_for_ext(ext: &str) -> Option<&'static str> {
    let map = EXT_MAP.get_or_init(|| {
        let mut m = HashMap::new();
        for (category, exts) in &policy().category_extensions {
            for e in exts {
                m.insert(e.to_lowercase(), category.clone());
            }
        }
        m
    });
    let e = ext.trim_start_matches('.').to_lowercase();
    map.get(&e).map(|s| s.as_str())
}
