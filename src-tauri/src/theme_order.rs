//! Theme order is local to the library, never part of an exported theme.
use crate::{builtin, library, storage};
use anyhow::{Result, ensure};
use serde_json::Value;
use std::{collections::HashMap, fs, path::Path};

#[derive(serde::Serialize)]
pub struct Theme {
    id: String,
    name: String,
    builtin: bool,
    appearance: Option<Value>,
}

fn scan(dir: &Path) -> Result<HashMap<String, Theme>> {
    let mut items = HashMap::new();
    for entry in fs::read_dir(dir.join("dream-skin/themes"))? {
        let id = entry?.file_name().to_string_lossy().into_owned();
        if let Ok(mut theme) = library::load_stored_dream_skin_theme(dir, &id) {
            items.insert(
                id.clone(),
                Theme {
                    builtin: builtin(&id),
                    id,
                    name: theme.config.name,
                    appearance: theme.config.extra_fields.remove("appearance"),
                },
            );
        }
    }
    Ok(items)
}

fn ids(items: &[Theme]) -> Vec<String> {
    items.iter().map(|t| t.id.clone()).collect()
}

fn arrange(dir: &Path, saved: &[String]) -> Result<Vec<Theme>> {
    let mut remaining = scan(dir)?;
    let mut ordered = Vec::with_capacity(remaining.len());
    ordered.extend(saved.iter().filter_map(|id| remaining.remove(id)));
    // Only previously unseen themes need the legacy built-in/ID sort.
    let mut new: Vec<_> = remaining.into_values().collect();
    new.sort_unstable_by(|a, b| b.builtin.cmp(&a.builtin).then_with(|| a.id.cmp(&b.id)));
    ordered.extend(new);
    Ok(ordered)
}

// The caller serializes reads and writes with Store::mutate.
pub fn ordered_list(dir: &Path) -> Result<Vec<Theme>> {
    let saved = storage::theme_order(dir)?;
    let items = arrange(dir, &saved)?;
    let current = ids(&items);
    if current != saved {
        storage::save_theme_order(dir, &current)?;
    }
    Ok(items)
}

pub fn reorder(dir: &Path, order: Vec<String>) -> Result<()> {
    let mut remaining = scan(dir)?;
    ensure!(
        order.len() == remaining.len() && order.iter().all(|id| remaining.remove(id).is_some()),
        "主题库已变化，请刷新后重新排序"
    );
    storage::save_theme_order(dir, &order)
}

pub fn record(dir: &Path, id: &str, aliases: &[String]) -> Result<()> {
    let mut order = storage::theme_order(dir)?;
    if order.is_empty() {
        // An import can precede the first overview in a new library.
        order = ids(&arrange(dir, &[])?);
        order.retain(|item| item != id);
    }
    let present = order.iter().any(|item| item == id);
    if present && aliases.is_empty() {
        return Ok(());
    }
    if !present {
        // When an old package ID is migrated, inherit its previous position.
        if let Some(old) = order.iter_mut().find(|item| aliases.contains(item)) {
            *old = id.to_owned();
        } else {
            order.push(id.to_owned());
        }
    }
    order.retain(|item| !aliases.contains(item));
    storage::save_theme_order(dir, &order)
}

pub fn remove(dir: &Path, id: &str) -> Result<()> {
    let mut order = storage::theme_order(dir)?;
    order.retain(|item| item != id);
    storage::save_theme_order(dir, &order)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{library, packages, seed};

    #[test]
    fn matches_legacy_order_then_appends_imports_and_keeps_updates_in_place() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path();
        seed(dir)?;
        storage::initialize(dir, true)?;
        let mut draft = library::load_stored_dream_skin_theme(dir, "mist-day")?;
        draft.config.id = "z-local".into();
        library::save_dream_skin_theme(dir, &draft)?;
        assert_eq!(
            ids(&ordered_list(dir)?),
            ["mist-day", "mist-night", "z-local"]
        );

        let source = tempfile::tempdir()?;
        for id in ["b-new", "a-new"] {
            draft.config.id = id.into();
            library::save_dream_skin_theme(source.path(), &draft)?;
            let path = source.path().join(format!("{id}.cskin"));
            packages::export(source.path(), id, &path, true)?;
            let item = packages::import(dir, &path)?;
            record(dir, &item.id, &item.aliases)?;
        }
        let mut order = ids(&ordered_list(dir)?);
        assert_eq!(
            order,
            ["mist-day", "mist-night", "z-local", "b-new", "a-new"]
        );
        order.rotate_right(1);
        reorder(dir, order.clone())?;
        storage::initialize(dir, true)?;
        assert_eq!(ids(&ordered_list(dir)?), order);
        draft.config.id = "aa-later".into();
        library::save_dream_skin_theme(source.path(), &draft)?;
        let latest = source.path().join("aa-later.zip");
        packages::export(source.path(), &draft.config.id, &latest, false)?;
        let added = packages::import(dir, &latest)?;
        record(dir, &added.id, &added.aliases)?;
        order.push(added.id);
        assert_eq!(ids(&ordered_list(dir)?), order);

        let path = source.path().join("a-new.cskin");
        let update = packages::import(dir, &path)?;
        assert!(update.updated);
        record(dir, &update.id, &update.aliases)?;
        assert_eq!(ids(&ordered_list(dir)?), order);
        library::delete_dream_skin_theme(dir, "a-new", None)?;
        remove(dir, "a-new")?;
        let restored = packages::import(dir, &path)?;
        record(dir, &restored.id, &restored.aliases)?;
        order.rotate_left(1);
        assert_eq!(ids(&ordered_list(dir)?), order);
        Ok(())
    }

    #[test]
    fn rejects_stale_or_duplicate_ids_and_merges_legacy_slots() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path();
        seed(dir)?;
        storage::initialize(dir, true)?;
        let order = ids(&ordered_list(dir)?);
        for bad in [
            vec![],
            vec![order[0].clone(); 2],
            vec![order[0].clone(), "missing".into()],
        ] {
            assert!(reorder(dir, bad).is_err());
            assert_eq!(storage::theme_order(dir)?, order);
        }
        record(dir, "merged", &order)?;
        assert_eq!(storage::theme_order(dir)?, ["merged"]);
        Ok(())
    }
}
