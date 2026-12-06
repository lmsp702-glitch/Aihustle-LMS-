from django.core.management.base import BaseCommand, CommandError
from pymongo.errors import PyMongoError

from core.mongodb import collection
from core.quiz_duration import normalize_course_quiz_durations


class Command(BaseCommand):
    help = "Set missing or invalid quiz durations to the 30-minute default."

    def add_arguments(self, parser):
        parser.add_argument(
            "--dry-run",
            action="store_true",
            help="Report courses that need updates without writing changes.",
        )

    def handle(self, *args, **options):
        courses = collection("courses")
        scanned = 0
        updated = 0
        try:
            documents = courses.find({}, {"_id": 1, "quizzes": 1, "modules": 1})
            for course in documents:
                scanned += 1
                if not normalize_course_quiz_durations(course):
                    continue
                if options["dry_run"]:
                    updated += 1
                    continue
                fields = {
                    field: course[field]
                    for field in ("quizzes", "modules")
                    if field in course
                }
                result = courses.update_one({"_id": course["_id"]}, {"$set": fields})
                if result.matched_count != 1:
                    raise CommandError(
                        f"Course {course.get('_id')} disappeared during duration migration."
                    )
                updated += 1
        except PyMongoError as migration_error:
            raise CommandError("Could not migrate quiz durations in MongoDB.") from migration_error

        action = "would update" if options["dry_run"] else "updated"
        self.stdout.write(
            self.style.SUCCESS(
                f"Scanned {scanned} courses; {action} {updated} courses."
            )
        )
