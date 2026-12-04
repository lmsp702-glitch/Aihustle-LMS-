def is_published_course(course, user=None):
    status = str(course.get("status", "")).strip().lower()
    if status == "published" and getattr(user, "account_type", None) == "hustler":
        return True
    if course.get("published") is False or course.get("isPublished") is False:
        return False
    if course.get("is_published") is False:
        return False
    return status not in {
        "draft",
        "unpublished",
        "inactive",
        "rejected",
        "archived",
    }


def remove_legacy_course_audio_fields(course):
    if not isinstance(course, dict):
        return course
    for module in course.get("modules", []) or []:
        if not isinstance(module, dict):
            continue
        for field in ("lessons", "videoLessons", "contentItems"):
            items = module.get(field)
            if not isinstance(items, list):
                continue
            for item in items:
                if not isinstance(item, dict):
                    continue
                item.pop("audioTracks", None)
                item.pop("videoAudioLanguage", None)
                nested_lesson = item.get("lesson")
                if isinstance(nested_lesson, dict):
                    nested_lesson.pop("audioTracks", None)
                    nested_lesson.pop("videoAudioLanguage", None)
    return course


def public_preview_course(course):
    preview_videos = []
    seen_video_ids = set()

    for module in course.get("modules", []) or []:
        if not isinstance(module, dict):
            continue

        candidates = []
        candidates.extend(module.get("lessons", []) or [])
        candidates.extend(module.get("videoLessons", []) or [])
        for item in module.get("contentItems", []) or []:
            if not isinstance(item, dict):
                continue
            if str(item.get("type", "")).lower() in {
                "video-lesson",
                "video_lesson",
                "lesson",
            }:
                candidates.append(item.get("lesson") or item)

        for lesson in candidates:
            if not isinstance(lesson, dict) or lesson.get("previewEnabled") is not True:
                continue
            video_url = lesson.get("videoUrl") or lesson.get("video")
            if not isinstance(video_url, str) or not video_url.startswith("https://"):
                continue
            video_id = str(lesson.get("_id") or lesson.get("id") or "")
            unique_key = video_id or video_url
            if unique_key in seen_video_ids:
                continue
            seen_video_ids.add(unique_key)
            preview_videos.append({
                "id": video_id,
                "title": lesson.get("title") or "Course video",
                "description": lesson.get("description") or "",
                "videoUrl": video_url,
                "durationSeconds": lesson.get("durationSeconds") or 0,
                "label": "Preview",
            })

    course_id = str(course.get("_id") or course.get("id") or "")
    return {
        "_id": course_id,
        "id": course_id,
        "title": course.get("title") or course.get("name") or "Course",
        "name": course.get("name") or course.get("title") or "Course",
        "description": course.get("description") or "",
        "category": course.get("category") or "",
        "difficulty": course.get("difficulty") or "",
        "thumbnailUrl": course.get("thumbnailUrl") or course.get("thumbnail_url") or "",
        "previewVideos": preview_videos,
    }
