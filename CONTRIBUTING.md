# Contributing to 6529 Seize Admin

Help editors spot problems before they publish. Start with an existing local test, a
fictional example and the result an editor needs to see.

## Contributing inference

Start with [`test/admin-forms.test.cjs`](test/admin-forms.test.cjs).

### Check form recovery with fictional data

Pick a form the tests already cover. List its fields, fill them with invented values and
change one to an invalid value. Compare the values before validation, after the error
and after correction. Check that the feedback points to the field that needs attention.

Reduce a failure to a local fixture and include a successful submission to a mock as a
control. Never use an admin account, production data, real uploads or live writes.

You can give an AI agent this starting prompt.

> Check whether an editor can correct one invalid field without losing unrelated input.
> Identify the relevant source and one counterexample to try. Give me a plan, the
> expected result and what remains unverified. Use only public material. Do not post,
> push or take any live action.

## Share your work

Check existing work for overlap and use one focused pull request. Include the revision,
a small example, how you checked it and any limits. For a larger effort, share one
result before asking people or agents to divide the rest. Review every suggestion
yourself. Sign off your own commits under the [Developer Certificate of
Origin](https://developercertificate.org/). Keep private data and security concerns out
of public reports.
