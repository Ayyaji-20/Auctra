import ast
import sys
from pathlib import Path

import pytest

BOX = Path(__file__).resolve().parents[3] / "scrapers" / "workqueue"
BOX_FILES = ["consumer.py", "message.py", "queue.py", "sqs_queue.py"]
BOX_MODULES = {f"scrapers.workqueue.{name[:-3]}" for name in BOX_FILES}
ALLOWED_THIRD_PARTY = {"boto3", "botocore"}


@pytest.mark.parametrize("file_name", BOX_FILES)
def test_queue_box_imports_only_stdlib_boto_and_itself(file_name):
    tree = ast.parse((BOX / file_name).read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            names = [alias.name for alias in node.names]
        elif isinstance(node, ast.ImportFrom):
            assert node.level == 0, f"{file_name}: relative import"
            names = [node.module or ""]
        else:
            continue
        for name in names:
            top = name.split(".")[0]
            assert (
                name in BOX_MODULES
                or top in sys.stdlib_module_names
                or top in ALLOWED_THIRD_PARTY
                or name == "__future__"
            ), f"{file_name} imports {name}"
