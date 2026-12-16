const todos = [];
const todoInput = document.getElementById('new-todo');
const todoList = document.getElementById('todo-list');

todoInput.addEventListener('keypress', (e) => {
  if (e.key === 'Enter') {
    const text = todoInput.value.trim();
    if (text) {
      todos.push({ text, done: false });
      todoInput.value = '';
      render();
    }
  }
});

todoList.addEventListener('click', (e) => {
  const li = e.target.closest('li');
  if (li) {
    const index = [...todoList.children].indexOf(li);
    todos[index].done = !todos[index].done;
    render();
  }
});

function render() {
  todoList.innerHTML = '';
  todos.forEach((todo) => {
    const li = document.createElement('li');
    li.textContent = todo.text;
    if (todo.done) {
      li.classList.add('done');
    }
    todoList.appendChild(li);
  });
}