"""Test error detection in PPSR result parsing."""
import sys
from pathlib import Path

# Add parent dir to path
sys.path.insert(0, str(Path(__file__).parent.parent))

from ppsr.run import SearchResult, _parse_results

# Mock Page object for testing
class MockPage:
    def __init__(self, text: str):
        self.text = text

    def inner_text(self, selector: str) -> str:
        return self.text


def test_error_detection():
    """Test that errors are correctly identified in results."""

    tests = [
        {
            "name": "Payment processing error",
            "body": "Error in payment processing, you may have been charged. Please contact your financial institution.",
            "expect_success": False,
            "expect_error": "Payment error",
        },
        {
            "name": "Quick motor vehicle search success",
            "body": "Quick motor vehicle search result. Registration number: ABC123",
            "expect_success": True,
            "expect_error": None,
        },
        {
            "name": "Payment declined error",
            "body": "Payment declined by your bank",
            "expect_success": False,
            "expect_error": "Payment declined",
        },
        {
            "name": "VIN not found",
            "body": "The VIN you entered was not found in our database.",
            "expect_success": False,
            "expect_error": "VIN not found or invalid",
        },
        {
            "name": "VIN invalid",
            "body": "Invalid VIN format.",
            "expect_success": False,
            "expect_error": "VIN not found or invalid",
        },
    ]

    print("\n" + "="*60)
    print("PPSR Error Detection Tests")
    print("="*60 + "\n")

    passed = 0
    failed = 0

    for test in tests:
        print(f"Test: {test['name']}")
        mock_page = MockPage(test['body'])

        # Call the actual parsing function with mock page
        # We need to mock the page.inner_text method
        class TestPage:
            def inner_text(self, selector):
                return test['body']

        result = _parse_results(TestPage(), "TEST_VIN_001")

        # Verify success flag
        if result.success == test['expect_success']:
            print(f"  ✓ Success flag correct: {result.success}")
            passed += 1
        else:
            print(f"  ✗ Success flag WRONG: got {result.success}, expected {test['expect_success']}")
            failed += 1

        # Verify error message
        if test['expect_error'] is None:
            if result.error is None:
                print(f"  ✓ Error is None (as expected)")
                passed += 1
            else:
                print(f"  ✗ Error should be None but got: {result.error}")
                failed += 1
        else:
            if result.error == test['expect_error']:
                print(f"  ✓ Error message correct: '{result.error}'")
                passed += 1
            else:
                print(f"  ✗ Error should be '{test['expect_error']}' but got: {result.error}")
                failed += 1

        print()

    print("="*60)
    print(f"Results: {passed} passed, {failed} failed")
    print("="*60 + "\n")

    # Additional test: SearchResult with crashed error
    print("Test: PPSR search crashed error")
    crashed = SearchResult(
        vin="TEST_VIN_002",
        success=False,
        raw_text="",
        interests=[],
        stolen=None,
        written_off=None,
        error="PPSR search crashed: Playwright launch failed",
    )
    if crashed.success is False and "crashed" in (crashed.error or ""):
        print(f"  ✓ Crashed error properly formatted: {crashed.error}")
        passed += 1
    else:
        print(f"  ✗ Crashed error malformed: success={crashed.success}, error={crashed.error}")
        failed += 1
    print()

    print("="*60)
    print(f"Results: {passed} passed, {failed} failed")
    print("="*60 + "\n")

    return failed == 0


if __name__ == "__main__":
    success = test_error_detection()
    sys.exit(0 if success else 1)
