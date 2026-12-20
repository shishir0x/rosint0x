import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRedditLink } from "../src/parseRedditLink.js";

test("parses Reddit post URLs across domains and formats", () => {
    assert.deepEqual(
        parseRedditLink("https://www.reddit.com/r/pics/comments/abc123/some_title/"),
        { kind: "post", postId: "abc123", subreddit: "pics" }
    );
    assert.deepEqual(
        parseRedditLink("old.reddit.com/comments/xyz789/title"),
        { kind: "post", postId: "xyz789", subreddit: "" }
    );
    assert.deepEqual(
        parseRedditLink("https://redd.it/short99"),
        { kind: "post", postId: "short99", subreddit: "" }
    );
});

test("parses Reddit comment URLs", () => {
    assert.deepEqual(
        parseRedditLink("https://www.reddit.com/r/AskReddit/comments/p123/question/c456/"),
        { kind: "comment", postId: "p123", commentId: "c456", subreddit: "AskReddit" }
    );
    assert.deepEqual(
        parseRedditLink("https://reddit.com/comments/p123/_/c789?context=3"),
        { kind: "comment", postId: "p123", commentId: "c789", subreddit: "" }
    );
});

test("detects Reddit mobile share links separately", () => {
    assert.deepEqual(
        parseRedditLink("https://www.reddit.com/r/blinkit/s/xamnx2oU9z"),
        { kind: "share", subreddit: "blinkit", code: "xamnx2oU9z" }
    );
});

test("returns null for usernames and user profile URLs", () => {
    assert.equal(parseRedditLink("spez"), null);
    assert.equal(parseRedditLink("u/spez"), null);
    assert.equal(parseRedditLink("https://www.reddit.com/user/spez/"), null);
    assert.equal(parseRedditLink("https://example.com/r/pics/comments/abc123/"), null);
});
